import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { DetailDrawer } from './DetailDrawer';
import type { SourceAttachment, SourceWithAttachments, TimestampRecord } from '../types';

function attachment(overrides: Partial<SourceAttachment> = {}): SourceAttachment {
  return {
    id: 'att-1',
    source_id: 'source-1',
    file_name: 'photo.png',
    relative_path: 'attachments/source-1/photo.png',
    mime_type: 'image/png',
    file_size: 1024,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function source(attachments: SourceAttachment[]): SourceWithAttachments {
  return {
    id: 'source-1',
    case_id: 'case-1',
    title: 'Test Source',
    source_type: 'URL',
    url: null,
    raw_text: null,
    reliability_code: 'A',
    credibility_code: 1,
    stance: null,
    reference_source_id: null,
    reference_entity_id: null,
    source_date: null,
    source_time: null,
    custom_metadata: '{}',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    attachments,
    reference: null,
  };
}

function timestamp(overrides: Partial<TimestampRecord> = {}): TimestampRecord {
  return {
    id: 'ts-1',
    source_attachment_id: 'att-1',
    ots_path: 'attachments/source-1/photo.png.ots',
    status: 'pending',
    created_at: '2026-01-01T00:00:00Z',
    confirmed_at: null,
    block_height: null,
    block_time: null,
    verification_notes: [],
    ...overrides,
  };
}

const handlers = {
  onUpdate: vi.fn().mockResolvedValue(undefined),
  onImportAttachment: vi.fn().mockResolvedValue(undefined),
  onDeleteAttachment: vi.fn().mockResolvedValue(undefined),
  onOpenAttachment: vi.fn().mockResolvedValue(undefined),
  resolveAttachmentUrl: vi.fn().mockResolvedValue(''),
  downloadMedia: vi.fn().mockResolvedValue(undefined),
};

function renderDrawer(overrides: Partial<Parameters<typeof DetailDrawer>[0]> = {}) {
  return render(
    <DetailDrawer
      isOpen
      onClose={vi.fn()}
      source={source([attachment()])}
      siblings={[]}
      entities={[]}
      timestampAttachment={vi.fn().mockResolvedValue(timestamp())}
      verifyTimestamp={vi.fn().mockResolvedValue(timestamp())}
      getTimestampStatus={vi.fn().mockResolvedValue(null)}
      {...handlers}
      {...overrides}
    />
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('DetailDrawer OpenTimestamps controls', () => {
  it('offers to stamp an attachment that has no timestamp', async () => {
    const getTimestampStatus = vi.fn().mockResolvedValue(null);
    renderDrawer({ getTimestampStatus });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Timestamp$/ })).toBeEnabled();
    });
    expect(getTimestampStatus).toHaveBeenCalledWith('att-1');
  });

  it('loads an existing timestamp instead of offering to stamp again', async () => {
    // This is the regression: without loading stored status, an already
    // stamped attachment showed an enabled "Timestamp" button and failed with
    // "Attachment already has a timestamp".
    const getTimestampStatus = vi.fn().mockResolvedValue(timestamp());

    renderDrawer({ getTimestampStatus });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Timestamped/ })).toBeDisabled();
    });
  });

  it('shows the attested block for a confirmed timestamp', async () => {
    const getTimestampStatus = vi.fn().mockResolvedValue(
      timestamp({
        status: 'confirmed',
        block_height: 800000,
        block_time: '2023-07-24T03:17:09+00:00',
        confirmed_at: '2026-01-02T00:00:00Z',
        verification_notes: ['Bitcoin block 800000 merkle root matches'],
      })
    );

    renderDrawer({ getTimestampStatus });

      // The status badge names the attested block.
      await waitFor(() => {
        expect(screen.getByText('confirmed · block 800000')).toBeInTheDocument();
      });
      expect(
        screen.getByText(/Bitcoin block 800000 merkle root matches/)
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Timestamped/ })).toBeDisabled();
    });

    it('verify is available for a pending timestamp and updates the badge', async () => {
      const getTimestampStatus = vi.fn().mockResolvedValue(timestamp());
      const verifyTimestamp = vi.fn().mockResolvedValue(
        timestamp({
          status: 'confirmed',
          block_height: 800000,
          verification_notes: ['Bitcoin block 800000 merkle root matches'],
        })
      );

      renderDrawer({ getTimestampStatus, verifyTimestamp });

      const verifyButton = await screen.findByRole('button', { name: /^Verify$/ });
      fireEvent.click(verifyButton);

      await waitFor(() => {
        expect(verifyTimestamp).toHaveBeenCalledWith('att-1');
      });
      await waitFor(() => {
        expect(screen.getByText('confirmed · block 800000')).toBeInTheDocument();
      });
    });

  it('surfaces a stamping failure to the operator', async () => {
    const getTimestampStatus = vi.fn().mockResolvedValue(null);
    const timestampAttachment = vi
      .fn()
      .mockRejectedValue(new Error('All calendar submissions failed'));

    renderDrawer({ getTimestampStatus, timestampAttachment });

    const stampButton = await screen.findByRole('button', { name: /^Timestamp$/ });
    fireEvent.click(stampButton);

    await waitFor(() => {
      expect(
        screen.getByText(/All calendar submissions failed/)
      ).toBeInTheDocument();
    });
  });
});

describe('DetailDrawer media download', () => {
  it('uses Chrome cookies only when the checkbox is selected', async () => {
    const downloadMedia = vi.fn().mockResolvedValue(undefined);
    renderDrawer({
      source: { ...source([]), url: 'https://x.com/i/status/123' },
      downloadMedia,
    });

    const cookiesCheckbox = screen.getByRole('checkbox', {
      name: /Include browser cookies/,
    });
    expect(cookiesCheckbox).not.toBeChecked();
    const browserSelect = screen.getByRole('combobox', { name: 'Cookie browser' });
    expect(browserSelect).toHaveValue('chrome');

    fireEvent.click(cookiesCheckbox);
    fireEvent.change(browserSelect, { target: { value: 'firefox' } });
    fireEvent.click(screen.getByRole('button', { name: 'Download Media' }));

    await waitFor(() => {
      expect(downloadMedia).toHaveBeenCalledWith(
        'source-1',
        'https://x.com/i/status/123',
        true,
        'firefox',
      );
    });
  });

  it('does not offer Chrome cookies when the source has no URL', () => {
    renderDrawer({ source: source([]) });

    expect(screen.queryByRole('checkbox', { name: /Include browser cookies/ })).not.toBeInTheDocument();
  });
});

describe('DetailDrawer Admiralty rating', () => {
  const entity = {
    id: 'entity-1',
    entity_type: 'organization',
    name: 'Reuters',
    description: null,
    case_id: null,
    is_global: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };

  function credibilitySelect(): HTMLSelectElement {
    return screen.getByLabelText(/Information Credibility/i) as HTMLSelectElement;
  }

  it('keeps credibility editable on a source that references an entity', async () => {
    // Regression: saving an entity-referencing source used to drop the
    // credibility patch, so the value snapped back after reload.
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    renderDrawer({
      onUpdate,
      source: { ...source([attachment()]), reference_entity_id: 'entity-1' },
      entities: [entity],
    });

    expect(credibilitySelect()).not.toBeDisabled();

    fireEvent.change(credibilitySelect(), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({ credibilityCode: 4 })
      );
    });
  });

  it('does not clear credibility when an entity reference is selected', async () => {
    renderDrawer({
      source: { ...source([attachment()]), credibility_code: 3 },
      entities: [entity],
    });

    fireEvent.change(screen.getByLabelText(/Reference/i), {
      target: { value: 'entity:entity-1' },
    });

    expect(credibilitySelect().value).toBe('3');
  });

  it('disables inherited reliability on entity references and both ratings on source references', () => {
    const sibling: SourceWithAttachments = {
      ...source([]),
      id: 'source-2',
      title: 'Original Dispatch',
      reliability_code: 'B',
      credibility_code: 2,
    };

    const { rerender } = renderDrawer({
      source: { ...source([]), reference_entity_id: 'entity-1' },
      siblings: [sibling],
      entities: [entity],
    });

    expect(screen.getByLabelText(/Source Reliability/i)).toBeDisabled();
    expect(credibilitySelect()).not.toBeDisabled();

    rerender(
      <DetailDrawer
        isOpen
        onClose={vi.fn()}
        source={{ ...source([]), id: 'source-3', reference_source_id: 'source-2' }}
        siblings={[sibling]}
        entities={[entity]}
        timestampAttachment={vi.fn().mockResolvedValue(timestamp())}
        verifyTimestamp={vi.fn().mockResolvedValue(timestamp())}
        getTimestampStatus={vi.fn().mockResolvedValue(null)}
        {...handlers}
      />
    );

    expect(screen.getByLabelText(/Source Reliability/i)).toBeDisabled();
    expect(credibilitySelect()).toBeDisabled();
  });
});

describe('DetailDrawer source lifecycle & clearing fields', () => {
  it('populates fields when opened from closed state and when switching sources', () => {
    const first: SourceWithAttachments = {
      ...source([]),
      id: 'source-1',
      title: 'First Report',
      url: 'https://example.com/first',
      raw_text: 'Initial transcript',
      stance: 'supports',
    };
    const second: SourceWithAttachments = {
      ...source([]),
      id: 'source-2',
      title: 'Second Report',
      url: 'https://example.com/second',
      raw_text: 'Follow-up notes',
      stance: 'refutes',
    };

    const baseProps = {
      onClose: vi.fn(),
      siblings: [first, second],
      entities: [],
      timestampAttachment: vi.fn().mockResolvedValue(timestamp()),
      verifyTimestamp: vi.fn().mockResolvedValue(timestamp()),
      getTimestampStatus: vi.fn().mockResolvedValue(null),
      ...handlers,
    };

    const { rerender } = render(
      <DetailDrawer {...baseProps} isOpen={false} source={null} />
    );

    rerender(<DetailDrawer {...baseProps} isOpen source={first} />);

    expect(screen.getByPlaceholderText('Source title')).toHaveValue('First Report');
    expect(screen.getByPlaceholderText('https://…')).toHaveValue('https://example.com/first');
    expect(screen.getByPlaceholderText('Captured source content')).toHaveValue('Initial transcript');

    rerender(<DetailDrawer {...baseProps} isOpen source={second} />);

    expect(screen.getByPlaceholderText('Source title')).toHaveValue('Second Report');
    expect(screen.getByPlaceholderText('https://…')).toHaveValue('https://example.com/second');
    expect(screen.getByPlaceholderText('Captured source content')).toHaveValue('Follow-up notes');
  });

  it('sends empty strings when clearing URL, raw text, and stance', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    const initial: SourceWithAttachments = {
      ...source([]),
      url: 'https://example.com/old',
      raw_text: 'Old notes',
      stance: 'supports',
    };

    renderDrawer({ onUpdate, source: initial });

    fireEvent.change(screen.getByPlaceholderText('https://…'), { target: { value: '' } });
    fireEvent.change(screen.getByPlaceholderText('Captured source content'), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByDisplayValue(/Supports/i), { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));

    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalledWith(
        'source-1',
        expect.objectContaining({
          url: '',
          rawText: '',
          stance: '',
        })
      );
    });
  });
});