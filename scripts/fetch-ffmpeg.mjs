#!/usr/bin/env node
/**
 * Stages the pinned LGPL FFmpeg tools (ffmpeg and ffprobe) for Tauri bundles.
 *
 * The archive SHA-256 values intentionally pin the downloaded builds. Update
 * the asset names and digests together when refreshing the FFmpeg version.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  copyFileSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(repoRoot, 'src-tauri', 'binaries');
const licensePath = join(outDir, 'FFmpeg-LGPL-2.1.txt');
const force = process.argv.includes('--force');
const license = {
  url: 'https://raw.githubusercontent.com/FFmpeg/FFmpeg/0cad0744d7/COPYING.LGPLv2.1',
  sha256: '246041b6ecf9bc32d718a62c57877c78b5eb397b6467e74ed7ae2626ab189c30',
};

const builds = {
  'win32-x64': {
    asset: 'ffmpeg-n9.1-latest-win64-lgpl-9.1.zip',
    sha256: '5c5c7f525783a4b5c6054717bcfb34fdc824fcef2eb92deadd8706b8832a2563',
  },
  'linux-x64': {
    asset: 'ffmpeg-n9.1-latest-linux64-lgpl-9.1.tar.xz',
    sha256: 'c0d50f9606f7bf8aba6ca7633a159f9aec0e0a4f6848d417bde52438ee04c4e2',
  },
  'linux-arm64': {
    asset: 'ffmpeg-n9.1-latest-linuxarm64-lgpl-9.1.tar.xz',
    sha256: '909ceece7cc631577c9f37d13026c991dcfba186bd737bed19837cdf58674517',
  },
};

function hostTriple() {
  const out = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
  const match = out.match(/^host:\s*(\S+)$/m);
  if (!match) throw new Error('Could not determine the Rust host target triple');
  return match[1];
}

function findExecutable(root, name) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) {
      return path;
    }
    if (entry.isDirectory()) {
      const found = findExecutable(path, name);
      if (found) return found;
    }
  }
  return undefined;
}

async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

const key = `${process.platform}-${process.arch}`;
const build = builds[key];
if (!build) {
  throw new Error(`No pinned FFmpeg build is configured for ${key}`);
}

const triple = hostTriple();
const ext = process.platform === 'win32' ? '.exe' : '';
const ffmpegPath = join(outDir, `ffmpeg-${triple}${ext}`);
const ffprobePath = join(outDir, `ffprobe-${triple}${ext}`);

const sidecarsExist = existsSync(ffmpegPath) && existsSync(ffprobePath);
const licenseExists = existsSync(licensePath);
if (sidecarsExist && licenseExists && !force) {
  console.log(`FFmpeg sidecars already staged for ${triple}`);
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });
const workDir = mkdtempSync(join(tmpdir(), 'osint-ffmpeg-'));

try {
  if (!sidecarsExist || force) {
    const archivePath = join(workDir, build.asset);
    const extractDir = join(workDir, 'extracted');
    mkdirSync(extractDir);

    const downloadUrl =
      `https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/${build.asset}`;
    console.log(`Downloading ${downloadUrl}`);

    const response = await fetch(downloadUrl, { redirect: 'follow' });
    if (!response.ok || !response.body) {
      throw new Error(`FFmpeg download failed: ${response.status} ${response.statusText}`);
    }
    await pipeline(response.body, createWriteStream(archivePath));

    const actualHash = await sha256(archivePath);
    if (actualHash !== build.sha256) {
      throw new Error(
        `FFmpeg archive SHA-256 mismatch: expected ${build.sha256}, got ${actualHash}`,
      );
    }

    execFileSync('tar', ['-xf', archivePath, '-C', extractDir], { stdio: 'inherit' });

    const ffmpegSource = findExecutable(extractDir, `ffmpeg${ext}`);
    const ffprobeSource = findExecutable(extractDir, `ffprobe${ext}`);
    if (!ffmpegSource || !ffprobeSource) {
      throw new Error('FFmpeg archive did not contain both ffmpeg and ffprobe executables');
    }

    copyFileSync(ffmpegSource, ffmpegPath);
    copyFileSync(ffprobeSource, ffprobePath);
    if (process.platform !== 'win32') {
      chmodSync(ffmpegPath, 0o755);
      chmodSync(ffprobePath, 0o755);
    }
  }

  if (!licenseExists || force) {
    const licenseTemp = join(workDir, 'COPYING.LGPLv2.1');
    console.log(`Downloading ${license.url}`);
    const response = await fetch(license.url, { redirect: 'follow' });
    if (!response.ok || !response.body) {
      throw new Error(`FFmpeg license download failed: ${response.status} ${response.statusText}`);
    }
    await pipeline(response.body, createWriteStream(licenseTemp));

    const actualHash = await sha256(licenseTemp);
    if (actualHash !== license.sha256) {
      throw new Error(
        `FFmpeg license SHA-256 mismatch: expected ${license.sha256}, got ${actualHash}`,
      );
    }
    copyFileSync(licenseTemp, licensePath);
  }

  console.log(`Staged FFmpeg sidecars and LGPL license for ${triple}`);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
