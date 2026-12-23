// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// Publish the portable packages as a GitHub release, in one command:
//
//   npm run release:github -- --repo <owner>/<name>
//
// It builds the portable packages (macOS on any host; Windows too when run on
// Windows), creates the release v<version> if it does not exist yet, and
// uploads the packages plus a SHA256SUMS.txt. Run it again to add or replace
// files — for instance once on a Mac or Linux machine and once on Windows, so
// one release ends up with the packages of both.
//
// Options:
//   --repo <owner>/<name>   the GitHub repository (or GH_REPO; or the
//                           "repository" field of package.json)
//   --draft                 create the release as a draft (not visible to others
//                           until published on GitHub)
//   --no-build              upload what is already in dist-pack/
//   --notes-file <file>     release notes (Markdown); default: a short text
//   --dry-run               show what would be built and uploaded; nothing is
//                           built, created or uploaded
//
// Authentication: a token in GITHUB_TOKEN or GH_TOKEN (needs "contents: write"
// on the repository); without one, the token of a logged-in GitHub CLI
// (`gh auth token`) is used.
//
// It talks to the GitHub REST API directly (Node's fetch), so it needs no extra
// tool and behaves the same on Windows, macOS and Linux.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const distPack = path.join(root, 'dist-pack');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const ver = pkg.version;
const tag = `v${ver}`;
const log = (m) => console.log(m);
const fail = (m) => {
  console.error(m);
  process.exit(1);
};

// ---- arguments ----------------------------------------------------------------
const argv = process.argv.slice(2);
const has = (name) => argv.includes(name);
const value = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const dryRun = has('--dry-run');
const draft = has('--draft');
const build = !has('--no-build');

function repoFromPackage() {
  const r = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  return /github\.com[:/]([^/]+\/[^/.]+)/.exec(r || '')?.[1];
}
const repo = value('--repo') || process.env.GH_REPO || repoFromPackage();
if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  fail(
    'Which repository? Pass --repo <owner>/<name>, set GH_REPO, or add a "repository" field to package.json.',
  );
}

// Overridable for tests against a local stand-in for the GitHub API.
const API = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, '');
const UPLOADS = (process.env.GITHUB_UPLOAD_URL || 'https://uploads.github.com').replace(/\/+$/, '');

// ---- 1. Build -------------------------------------------------------------------
// What a release carries: the ready-to-run portable packages, and the two parts
// they are made of (main package + platform package) for upgrading one of them.
const isAsset = (f) =>
  f.startsWith(`dishywarden-${ver}-`) &&
  /-(macos|win|linux)-(arm64|x64)\.(tar\.gz|zip)$|-app\.(tar\.gz|zip)$/.test(f);
const kind = (f) =>
  f.includes('-platform-') ? 'platform package' : f.includes('-app.') ? 'main package' : 'full';

if (build && !dryRun) {
  const npm = (script) => {
    log(`=> npm run ${script}`);
    execFileSync('npm', ['run', script], {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
  };
  if (process.platform === 'win32') npm('pack:exe');
  npm('pack:mac'); // runs on any host
} else if (build) {
  log(
    `(dry run) would build: ${process.platform === 'win32' ? 'npm run pack:exe, ' : ''}npm run pack:mac`,
  );
}

const assets = fs.existsSync(distPack) ? fs.readdirSync(distPack).filter(isAsset).sort() : [];
if (!assets.length) fail(`No portable packages for ${ver} in ${distPack}. Run without --no-build.`);
if (!assets.some((f) => /-win-(arm64|x64)\.zip$/.test(f)) && process.platform !== 'win32') {
  log(
    'Note: no Windows package here — it can only be built on Windows. Run this command there too to add it to the same release.',
  );
}

// ---- 2. Checksums -----------------------------------------------------------------
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sums = assets.map((f) => `${sha256(path.join(distPack, f))}  ${f}`).join('\n') + '\n';
const hostName = { win32: 'windows', darwin: 'macos' }[process.platform] ?? process.platform;
const sumsName = `SHA256SUMS-${hostName}.txt`;
// One checksum file per build host, so the Windows run does not replace the
// list written by the macOS or Linux run (and the other way round).
const sumsFile = path.join(distPack, sumsName);
if (!dryRun) fs.writeFileSync(sumsFile, sums);

log('');
log(`Release ${tag} of ${repo}${draft ? ' (draft)' : ''}:`);
for (const f of assets) {
  const mb = (fs.statSync(path.join(distPack, f)).size / 1048576).toFixed(1);
  log(`  ${f.padEnd(52)} ${mb.padStart(6)} MB  ${kind(f)}`);
}
log(`  ${sumsName}`);
if (dryRun) {
  log('');
  log('(dry run) nothing was created or uploaded.');
  process.exit(0);
}

// ---- 3. GitHub ----------------------------------------------------------------------
function token() {
  const env = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (env) return env.trim();
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}
const auth = token();
if (!auth) {
  fail(
    'No GitHub token: set GITHUB_TOKEN (or GH_TOKEN), or log in with the GitHub CLI (gh auth login).',
  );
}

async function gh(method, url, body, headers = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${auth}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'release-script',
      ...headers,
    },
    body,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, ok: res.ok, json, text };
}
const explain = (r) => `HTTP ${r.status} ${r.json?.message || r.text.slice(0, 200)}`;

const notesFile = value('--notes-file');
const notes = notesFile
  ? fs.readFileSync(path.resolve(notesFile), 'utf8')
  : [
      `Portable packages of version ${ver}. They include the Node.js runtime; nothing else has to be installed.`,
      '',
      '- **macOS**: `…-macos-arm64.tar.gz` (Apple silicon) or `…-macos-x64.tar.gz` (Intel). Unpack and double-click `DishyWarden.command`; see `README.txt` inside for the one-time step macOS requires.',
      '- **Windows**: `…-win-x64.zip`. Unpack and double-click `DishyWarden.exe`.',
      '- `…-app.*` is the main package and `…-platform-*` the platform package: the two parts a portable folder is made of, for replacing one of them.',
      '',
      'An installed copy upgrades itself; these downloads are for a first install.',
      '',
    ].join('\n');

// The release for this tag: reuse it when it exists, so a second run (from the
// other operating system) adds its files to the same release.
let release;
const found = await gh('GET', `${API}/repos/${repo}/releases/tags/${tag}`);
if (found.ok) {
  release = found.json;
  log(`=> Release ${tag} exists; adding / replacing files`);
} else if (found.status === 404) {
  // No release with this tag. (A draft is not found by tag: look through the list.)
  const list = await gh('GET', `${API}/repos/${repo}/releases?per_page=100`);
  release = list.ok ? (list.json || []).find((r) => r.tag_name === tag) : null;
  if (!release) {
    log(`=> Creating release ${tag}`);
    const made = await gh(
      'POST',
      `${API}/repos/${repo}/releases`,
      JSON.stringify({ tag_name: tag, name: `${pkg.name} ${ver}`, body: notes, draft }),
      { 'content-type': 'application/json' },
    );
    if (!made.ok) fail(`Could not create the release: ${explain(made)}`);
    release = made.json;
  } else {
    log(`=> Draft release ${tag} exists; adding / replacing files`);
  }
} else {
  fail(`Could not look up the release: ${explain(found)}`);
}

// Upload. A file of the same name from an earlier run is replaced.
for (const name of [...assets, sumsName]) {
  const existing = (release.assets || []).find((a) => a.name === name);
  if (existing) {
    const del = await gh('DELETE', `${API}/repos/${repo}/releases/assets/${existing.id}`);
    if (!del.ok && del.status !== 404) fail(`Could not replace ${name}: ${explain(del)}`);
  }
  const data = fs.readFileSync(path.join(distPack, name));
  log(`=> Uploading ${name} (${(data.length / 1048576).toFixed(1)} MB)`);
  const up = await gh(
    'POST',
    `${UPLOADS}/repos/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
    data,
    { 'content-type': 'application/octet-stream', 'content-length': String(data.length) },
  );
  if (!up.ok) fail(`Upload of ${name} failed: ${explain(up)}`);
}

log('');
log(`Done: ${release.html_url || `https://github.com/${repo}/releases/tag/${tag}`}`);
if (release.draft) log('The release is a draft: publish it on GitHub to make it visible.');
