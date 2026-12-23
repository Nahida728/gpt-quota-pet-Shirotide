const { REPOSITORY } = require('./brand');

const API = `https://api.github.com/repos/${REPOSITORY}/releases`;
const RELEASES_API = `${API}?per_page=30`;

async function readReleases(fetchImpl, tag) {
  const url = tag ? `${API}/tags/v${encodeURIComponent(tag)}` : RELEASES_API;
  const response = await fetchImpl(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'codex-quota-monitor' },
    redirect: 'error', signal: AbortSignal.timeout(tag ? 8000 : 20000)
  });
  if (!response.ok || !response.body) throw new Error('CHECK_FAILED');
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 2 * 1024 * 1024) throw new Error('INVALID_MANIFEST');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// The GitHub provider supplies Atom HTML, the portable release API supplies Markdown.
// Only bounded plain-text lines, never the remote DOM or its links, cross the bridge.
function releaseNotes(value, version) {
  if (Array.isArray(value)) value = value.find(item => item?.version === version)?.note;
  if (typeof value !== 'string') return null;
  const text = value.slice(0, 32768)
    .replace(/<\/?(?:p|li|ul|ol|br|h[1-6])\b[^>]{0,500}>/gi, '\n')
    .replace(/<[^>\n]{1,1000}>/g, '')
    .replace(/&(amp|quot|apos|lt|gt|nbsp|#39);/g, (_, entity) =>
      ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', '#39': "'" })[entity])
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ');
  const sections = { zh: [], en: [], common: [] };
  let language = 'common';
  for (const line of text.split('\n')) {
    const item = line.slice(0, 1024).trim().replace(/^(?:#{1,6}|[-+*]|\d+[.)])\s+/, '')
      .replace(/!?(?:\[([^\]]{0,300})\]\([^)]*\))/g, '$1')
      .replace(/\*\*|__|`/g, '').trim();
    if (!item || /^([-=_*]{3,}|https?:\/\/\S+|No content\.?|\[no content\])$/i.test(item)) continue;
    if (/^(?:中文|简体中文|Chinese|zh[-_]?CN)[:：]?$/i.test(item)) { language = 'zh'; continue; }
    if (/^(?:英文|English|en[-_]?US)[:：]?$/i.test(item)) { language = 'en'; continue; }
    if (/^(?:Windows x64|下载与安装|安装包|校验|Downloads?|Assets?|Checksums?|SHA-?256)[:：]?$/i.test(item)) {
      language = null;
      continue;
    }
    if (language && sections[language].length < 40) sections[language].push(item.slice(0, 512));
  }
  if (!sections.zh.length && !sections.en.length && !sections.common.length) return null;
  return {
    zh: sections.zh.length ? sections.zh : sections.common.length ? sections.common : sections.en,
    en: sections.en.length ? sections.en : sections.common.length ? sections.common : sections.zh
  };
}

module.exports = { RELEASES_API, readReleases, releaseNotes };
