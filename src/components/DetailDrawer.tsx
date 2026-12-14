import { useEffect, useRef, useState } from 'react';
import type { SourceWithAttachments, SourceType, SourceCustomMetadata, SourceAttachment, Stance, Entity, TimestampRecord, CookieBrowser } from '../types';
import { mediaKind } from '../types';
import { MediaPreview } from './MediaPreview';
import { SourceFields } from './SourceFields';
import { useSourceForm, type SourceFormInitial } from './useSourceForm';
import { selectionOf } from './ReferenceSelect';
import { pickFile, type PickerMode } from '../utils/filePicker';
import { confirmNative } from '../utils/dialog';
import { readLocation, isValidCoordinate, formatCoordinate, LAT_KEY, LON_KEY, LOCATION_LABEL_KEY } from '../utils/geo';
import {
  COORDINATE_FORMATS,
  FORMAT_LABELS,
  FORMAT_HINTS,
  formatCoordinateIn,
  parseCoordinateIn,
  type CoordinateFormat,
} from '../utils/coordinates';

interface DetailDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  source: SourceWithAttachments | null;
  /** Sibling sources in the same container, for the reference dropdown. */
  siblings: SourceWithAttachments[];
  entities: Entity[];
  onUpdate: (id: string, params: Partial<{
    title: string;
    sourceType: SourceType;
    url: string;
    rawText: string;
    reliabilityCode: string;
    credibilityCode: number;
    stance: Stance | '';
    referenceSourceId: string;
    referenceEntityId: string;
    sourceDate: string;
    sourceTime: string;
    customMetadata: SourceCustomMetadata;
  }>) => Promise<unknown>;
  onImportAttachment: (sourceId: string, sourcePath: string) => Promise<unknown>;
  onDeleteAttachment: (sourceId: string, attachmentId: string, relativePath: string) => Promise<void>;
  onOpenAttachment: (relativePath: string) => Promise<void>;
  resolveAttachmentUrl: (relativePath: string) => Promise<string>;
  downloadMedia: (
    sourceId: string,
    url: string,
    includeBrowserCookies: boolean,
    cookieBrowser: CookieBrowser,
  ) => Promise<unknown>;
  timestampAttachment: (attachmentId: string) => Promise<TimestampRecord>;
  verifyTimestamp: (attachmentId: string) => Promise<TimestampRecord>;
  getTimestampStatus: (attachmentId: string) => Promise<TimestampRecord | null>;
}

export function DetailDrawer(props: DetailDrawerProps) {
  if (!props.isOpen || !props.source) return null;
  // Keying by source.id ensures opening the drawer or switching between sources
  // remounts the form with fresh initial state rather than keeping stale values.
  return <DetailDrawerContent key={props.source.id} {...props} source={props.source} />;
}

type DetailDrawerContentProps = Omit<DetailDrawerProps, 'isOpen' | 'source'> & {
  source: SourceWithAttachments;
};

const COOKIE_BROWSER_LABELS: Record<CookieBrowser, string> = {
  chrome: 'Chrome',
  edge: 'Microsoft Edge',
  firefox: 'Firefox',
};

function DetailDrawerContent({
  onClose,
  source,
  siblings,
  entities,
  onUpdate,
  onImportAttachment,
  onDeleteAttachment,
  onOpenAttachment,
  resolveAttachmentUrl,
  downloadMedia,
  timestampAttachment,
  verifyTimestamp,
  getTimestampStatus,
}: DetailDrawerContentProps) {
  // The form owns the shared fields; the drawer adds location on top.
  const form = useSourceForm({
    siblings,
    entities,
    initial: toFormInitial(source),
  });
  const [locationLabel, setLocationLabel] = useState('');
  const [coordFormat, setCoordFormat] = useState<CoordinateFormat>('dd');
  // Canonical decimal degrees. The text field is only a rendering of this, so
  // switching notation never accumulates rounding error.
  const [coord, setCoord] = useState<{ lat: number; lon: number } | null>(null);
  const [coordText, setCoordText] = useState('');
  const [coordError, setCoordError] = useState<string | null>(null);
  // Lets the source-reset effect read the current notation without re-running
  // every time the user switches format.
  const coordFormatRef = useRef<CoordinateFormat>('dd');
  coordFormatRef.current = coordFormat;
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [includeBrowserCookies, setIncludeBrowserCookies] = useState(false);
  const [cookieBrowser, setCookieBrowser] = useState<CookieBrowser>('chrome');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [timestamping, setTimestamping] = useState<Set<string>>(new Set());
  const [timestampError, setTimestampError] = useState<Record<string, string>>({});
  const [timestamps, setTimestamps] = useState<Record<string, TimestampRecord>>({});

  useEffect(() => {
    const location = readLocation(source.custom_metadata);
    setCoord(location ? { lat: location.lat, lon: location.lon } : null);
    setCoordText(location ? safeFormat(location.lat, location.lon, coordFormatRef.current) : '');
    setCoordError(null);
    setLocationLabel(location?.label ?? '');

    setSaveError(null);
  }, [source]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Load the stored timestamp for every attachment when the drawer opens, so
  // an already-stamped item shows its real state instead of offering to stamp
  // it again.
  const attachmentIds = source.attachments.map(a => a.id).join(',');

  useEffect(() => {
    if (!attachmentIds) {
      setTimestamps({});
      return;
    }

    let cancelled = false;
    const ids = attachmentIds.split(',').filter(Boolean);

    void (async () => {
      const loaded: Record<string, TimestampRecord> = {};
      for (const id of ids) {
        try {
          const record = await getTimestampStatus(id);
          if (record) loaded[id] = record;
        } catch {
          // A missing or unreadable status is not fatal; the attachment simply
          // shows no timestamp.
        }
      }
      if (!cancelled) setTimestamps(loaded);
    })();

    return () => {
      cancelled = true;
    };
  }, [attachmentIds, getTimestampStatus]);

  /**
   * Switches notation and rewrites the field in place, so the value can be
   * copied straight into other mapping software.
   */
  const handleFormatChange = (next: CoordinateFormat) => {
    if (next === coordFormat) return;

    // Prefer the canonical value; fall back to whatever is typed so a
    // hand-entered coordinate still converts.
    const source = coord ?? parseCoordinateIn(coordText, coordFormat);
    setCoordFormat(next);
    setCoordError(null);

    if (!source) {
      if (coordText.trim() !== '') {
        setCoordError(`Could not read that as ${FORMAT_LABELS[coordFormat]}.`);
      }
      return;
    }
    if (!isValidCoordinate(source.lat, source.lon)) {
      setCoordError('That coordinate is out of range.');
      return;
    }

    setCoord(source);
    setCoordText(safeFormat(source.lat, source.lon, next));
  };

  const handleSave = async () => {
    setSaveError(null);

    // Location is optional, but unparseable input is a mistake worth catching.
    const hasCoord = coordText.trim() !== '';
    let customMetadata: SourceCustomMetadata | undefined;
    if (hasCoord) {
      const parsed = coord ?? parseCoordinateIn(coordText, coordFormat);
      if (!parsed) {
        setSaveError(`Could not read that as ${FORMAT_LABELS[coordFormat]}.`);
        return;
      }
      if (!isValidCoordinate(parsed.lat, parsed.lon)) {
        setSaveError('Latitude must be -90…90 and longitude -180…180.');
        return;
      }

      const existing = parseMetadata(source.custom_metadata);
      customMetadata = {
        ...existing,
        [LAT_KEY]: parsed.lat,
        [LON_KEY]: parsed.lon,
        [LOCATION_LABEL_KEY]: locationLabel.trim() || null,
      };
    } else {
      // Clearing the fields removes the location keys but keeps other metadata.
      const existing = parseMetadata(source.custom_metadata);
      if (LAT_KEY in existing || LON_KEY in existing || LOCATION_LABEL_KEY in existing) {
        const { [LAT_KEY]: _lat, [LON_KEY]: _lon, [LOCATION_LABEL_KEY]: _label, ...rest } = existing;
        customMetadata = rest;
      }
    }

    setSaving(true);
    try {
      // The form assembles the shared fields; the drawer adds the location.
      const values = form.values();
      if (!values) {
        setSaveError('A title is required.');
        return;
      }

      await onUpdate(source.id, {
        ...values,
        // Empty strings / 0 clear the stored values; the backend maps them to
        // NULL. Sending `undefined` would leave the old value in place.
        url: values.url ?? '',
        rawText: values.rawText ?? '',
        stance: values.stance ?? '',
        reliabilityCode: values.reliabilityCode ?? '',
        credibilityCode: values.credibilityCode ?? 0,
        sourceDate: values.sourceDate ?? '',
        sourceTime: values.sourceDate ? values.sourceTime ?? '' : '',
        customMetadata,
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleAttach = async (mode: PickerMode) => {
    setUploadError(null);
    try {
      const path = await pickFile(mode);
      if (!path) return;
      setUploading(true);
      await onImportAttachment(source.id, path);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const handleDownloadMedia = async () => {
    if (!source.url) return;
    setDownloadError(null);
    const confirmed = await confirmNative(
      `Download media from "${source.url}" and preserve it as an attachment?\n\nThis uses the network and may take a while for large files.${includeBrowserCookies ? `\n\nyt-dlp will access cookies from your ${COOKIE_BROWSER_LABELS[cookieBrowser]} profile for this download.` : ''}`,
      'Download Media',
      false,
    );
    if (!confirmed) {
      return;
    }
    setDownloading(true);
    try {
      await downloadMedia(source.id, source.url, includeBrowserCookies, cookieBrowser);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloading(false);
    }
  };

  const handleTimestampAttachment = async (attachmentId: string) => {
      setTimestampError((prev) => {
        const next = { ...prev };
        delete next[attachmentId];
        return next;
      });
      setTimestamping((prev) => new Set([...prev, attachmentId]));
      try {
        const record = await timestampAttachment(attachmentId);
        setTimestamps((prev) => ({ ...prev, [attachmentId]: record }));
      } catch (err) {
        setTimestampError((prev) => ({
          ...prev,
          [attachmentId]: err instanceof Error ? err.message : String(err),
        }));
      } finally {
        setTimestamping((prev) => {
          const next = new Set(prev);
          next.delete(attachmentId);
          return next;
        });
      }
    };

    const handleVerifyTimestamp = async (attachmentId: string) => {
      setTimestampError((prev) => {
        const next = { ...prev };
        delete next[attachmentId];
        return next;
      });
      setTimestamping((prev) => new Set([...prev, attachmentId]));
      try {
        const record = await verifyTimestamp(attachmentId);
        setTimestamps((prev) => ({ ...prev, [attachmentId]: record }));
      } catch (err) {
        setTimestampError((prev) => ({
          ...prev,
          [attachmentId]: err instanceof Error ? err.message : String(err),
        }));
      } finally {
        setTimestamping((prev) => {
          const next = new Set(prev);
          next.delete(attachmentId);
          return next;
        });
      }
    };

  const handleDeleteAttachment = async (attachment: SourceAttachment) => {
    const confirmed = await confirmNative(
      `Delete attachment "${attachment.file_name}"?`,
      'Delete Attachment',
    );
    if (!confirmed) return;
    await onDeleteAttachment(source.id, attachment.id, attachment.relative_path);
  };

  // Classify through the shared helper so the drawer and MediaPreview always
  // agree; a MIME-only check here would list a video as a document whenever
  // the stored MIME type was generic (e.g. application/octet-stream).
  const media = source.attachments.filter(a => mediaKind(a) !== 'other');
  const documents = source.attachments.filter(a => mediaKind(a) === 'other');

    /**
     * Renders one attachment with its OpenTimestamps controls.
     *
     * A pending timestamp offers "Verify" because the calendar only publishes a
     * blockchain attestation once its aggregation transaction is mined, which
     * takes hours. A confirmed timestamp shows the attested block so the operator
     * can see *what* proved the file's existence.
     */
    const renderAttachment = (attachment: SourceAttachment) => {
      const ts = timestamps[attachment.id];
      const isTimestamping = timestamping.has(attachment.id);
      const tsError = timestampError[attachment.id];

      const statusClass =
        ts?.status === 'confirmed'
          ? 'bg-emerald-500/20 text-emerald-400'
          : ts?.status === 'failed'
            ? 'bg-red-500/20 text-red-400'
            : 'bg-amber-500/20 text-amber-400';

      return (
        <div key={attachment.id} className="flex flex-col gap-1">
          <MediaPreview
            attachment={attachment}
            resolveUrl={resolveAttachmentUrl}
            onOpen={(path) => void onOpenAttachment(path)}
            onDelete={handleDeleteAttachment}
          />
          <div className="flex gap-1">
            <button
              type="button"
              className="btn-secondary text-[10px] px-2 py-1"
              onClick={() => void handleTimestampAttachment(attachment.id)}
              disabled={isTimestamping || !!ts}
              title="Create OpenTimestamps proof for this attachment"
            >
              {isTimestamping ? 'Timestamping…' : ts ? 'Timestamped' : 'Timestamp'}
            </button>
            {ts && ts.status !== 'failed' && (
              <button
                type="button"
                className="btn-secondary text-[10px] px-2 py-1"
                onClick={() => void handleVerifyTimestamp(attachment.id)}
                disabled={isTimestamping}
                title={
                  ts.status === 'confirmed'
                    ? 'Re-verify the Bitcoin block attestation'
                    : 'Ask the calendars whether a Bitcoin attestation is available yet'
                }
              >
                {isTimestamping ? 'Checking…' : 'Verify'}
              </button>
            )}
            {ts && (
              <span className={`text-[10px] px-2 py-1 rounded ${statusClass}`}>
                {ts.status}
                {ts.block_height !== null && ts.block_height !== undefined
                  ? ` · block ${ts.block_height}`
                  : ''}
              </span>
            )}
          </div>
          {ts?.block_time && (
            <p className="text-[10px] text-zinc-500">
              Bitcoin block time: {new Date(ts.block_time).toLocaleString()}
            </p>
          )}
          {tsError && <p className="text-[10px] text-red-400">{tsError}</p>}
          {!tsError && ts?.verification_notes?.length ? (
            <p className="text-[10px] text-zinc-500">{ts.verification_notes.join(' · ')}</p>
          ) : null}
        </div>
      );
    };

    return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside className="relative w-full max-w-xl h-full bg-zinc-900 border-l border-zinc-800 flex flex-col shadow-2xl">
        <header className="flex items-center justify-between px-5 py-4 border-b border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-100">Source Details</h2>
          <button type="button" onClick={onClose} className="btn-ghost p-1.5" title="Close">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <SourceFields
            form={form}
            siblings={siblings}
            entities={entities}
            disabled={saving}
          />


          <section>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold text-zinc-200">
                Attachments ({source.attachments.length})
              </h3>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  onClick={() => void handleAttach('media')}
                  disabled={uploading || downloading}
                  title="Attach an image, video, or audio file"
                >
                  {uploading ? 'Importing…' : 'Add Media'}
                </button>
                <button
                  type="button"
                  className="btn-secondary text-xs"
                  onClick={() => void handleAttach('any')}
                  disabled={uploading || downloading}
                  title="Attach any file"
                >
                  Add File
                </button>
                {source.url && (
                  <button
                    type="button"
                    className="btn-secondary text-xs"
                    onClick={handleDownloadMedia}
                    disabled={downloading || !source.url}
                    title="Download the image or video at this URL and preserve it as an attachment"
                  >
                    {downloading ? 'Downloading…' : 'Download Media'}
                  </button>
                )}
              </div>
            </div>

            {source.url && (
              <div className="mb-2 flex items-center gap-3 text-xs text-zinc-400">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={includeBrowserCookies}
                    onChange={(event) => setIncludeBrowserCookies(event.target.checked)}
                    disabled={downloading}
                    className="rounded border-zinc-600 bg-zinc-800 text-amber-500 focus:ring-amber-500"
                  />
                  <span title="Allows yt-dlp to use your selected browser's signed-in session for this download.">
                    Include browser cookies
                  </span>
                </label>
                <select
                  aria-label="Cookie browser"
                  value={cookieBrowser}
                  onChange={(event) => {
                    const selected = event.currentTarget.value;
                    if (selected === 'chrome' || selected === 'edge' || selected === 'firefox') {
                      setCookieBrowser(selected);
                    }
                  }}
                  disabled={downloading || !includeBrowserCookies}
                  className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-zinc-200"
                >
                  <option value="chrome">Chrome</option>
                  <option value="edge">Microsoft Edge</option>
                  <option value="firefox">Firefox</option>
                </select>
                <span className="text-zinc-500">(for age-restricted content)</span>
              </div>
            )}

            {uploadError && (
              <p className="mb-2 text-xs text-red-400">{uploadError}</p>
            )}

            {downloadError && (
              <p className="mb-2 text-xs text-red-400">{downloadError}</p>
            )}

            {source.attachments.length === 0 ? (
              <p className="text-xs text-zinc-500">No attachments.</p>
            ) : (
              <div className="space-y-3">
                              {media.length > 0 && (
                                <div className="grid grid-cols-2 gap-2">
                                  {media.map(attachment => renderAttachment(attachment))}
                                </div>
                              )}
                              {documents.length > 0 && (
                                <div className="grid grid-cols-2 gap-2">
                                  {documents.map(attachment => renderAttachment(attachment))}
                                </div>
                              )}
                            </div>
                          )}
                        </section>

          <section className="card p-4">
            <h3 className="text-sm font-semibold text-zinc-200 mb-3">Location</h3>
            <p className="text-[11px] text-zinc-500 mb-3">
              Optional. Geolocated sources appear on the event dashboard map.
            </p>

            <div className="mb-3">
              <label className="block text-xs font-medium text-zinc-400 mb-1">Coordinates</label>
              <input
                type="text"
                value={coordText}
                onChange={(e) => {
                  const text = e.target.value;
                  setCoordText(text);
                  setCoordError(null);
                  // Keep the canonical value in step with what is typed.
                  setCoord(parseCoordinateIn(text, coordFormat));
                }}
                className="input font-mono"
                placeholder={FORMAT_HINTS[coordFormat]}
                spellCheck={false}
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {COORDINATE_FORMATS.map(format => (
                  <button
                    key={format}
                    type="button"
                    onClick={() => handleFormatChange(format)}
                    aria-pressed={coordFormat === format}
                    title={`Show as ${FORMAT_LABELS[format]} (${FORMAT_HINTS[format]})`}
                    className={
                      coordFormat === format
                        ? 'px-2 py-1 rounded text-[11px] font-medium bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'px-2 py-1 rounded text-[11px] font-medium bg-zinc-800 text-zinc-400 border border-zinc-700 hover:text-zinc-200 hover:border-zinc-600'
                    }
                  >
                    {FORMAT_LABELS[format]}
                  </button>
                ))}
              </div>
              {coordError && <p className="mt-1.5 text-[11px] text-red-400">{coordError}</p>}
            </div>

            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1">Place name</label>
              <input
                type="text"
                value={locationLabel}
                onChange={(e) => setLocationLabel(e.target.value)}
                className="input"
                placeholder="London, UK"
              />
            </div>

            {coord && isValidCoordinate(coord.lat, coord.lon) && (
              <p className="mt-2 text-[11px] text-zinc-500">
                {formatCoordinate(coord.lat, coord.lon)}
              </p>
            )}
          </section>

          <section>
            <h3 className="text-sm font-semibold text-zinc-200 mb-2">Custom Metadata</h3>
            <pre className="text-xs text-zinc-400 bg-zinc-950 rounded-lg p-3 overflow-x-auto">
              {formatMetadata(source.custom_metadata)}
            </pre>
          </section>
        </div>

        <footer className="flex items-center justify-between gap-3 px-5 py-4 border-t border-zinc-800">
          <span className="text-xs text-red-400">{saveError}</span>
          <div className="flex gap-3">
            <button type="button" onClick={onClose} className="btn-secondary" disabled={saving}>
              Close
            </button>
            <button type="button" onClick={handleSave} className="btn-primary" disabled={saving || !form.canSubmit}>
              {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}

function formatMetadata(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/**
 * Formats a coordinate, falling back to decimal degrees when the requested
 * notation cannot represent it (MGRS stops at 84°N, for example).
 */
function safeFormat(lat: number, lon: number, format: CoordinateFormat): string {
  try {
    return formatCoordinateIn(lat, lon, format);
  } catch {
    return formatCoordinateIn(lat, lon, 'dd');
  }
}

/** Parses stored metadata, tolerating malformed JSON. */
function parseMetadata(raw: string): SourceCustomMetadata {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as SourceCustomMetadata;
    }
  } catch {
    // fall through
  }
  return {};
}

/** Projects a stored source onto the shared form's initial values. */
function toFormInitial(source: SourceWithAttachments): SourceFormInitial {
  return {
    title: source.title,
    sourceType: source.source_type,
    url: source.url,
    rawText: source.raw_text,
    reliabilityCode: source.reliability_code,
    credibilityCode: source.credibility_code,
    stance: source.stance,
    reference: selectionOf(source),
    sourceDate: source.source_date,
    sourceTime: source.source_time,
  };
}
