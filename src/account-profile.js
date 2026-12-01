const fs = require('node:fs/promises');
const { decodeJwtPayload } = require('./subscription-service');
const { readBoundedText } = require('./reset-checkpoints');
const { imageDimensions } = require('./background-image');

function emailAddress(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/.test(value) ? value : null;
}

async function loadAvatar(url, fetchImpl) {
  if (typeof url !== 'string' || url.length > 8192) return null;
  const source = new URL(url);
  if (source.protocol !== 'https:' || source.username || source.password || source.port ||
      !/(?:^|\.)(?:chatgpt\.com|openai\.com|oaistatic\.com|oaiusercontent\.com|googleusercontent\.com|cdn\.auth0\.com)$/.test(source.hostname)) return null;
  const response = await fetchImpl(source.href, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4500) });
  const limit = 512 * 1024;
  const mime = response.headers.get('content-type')?.split(';')[0];
  if (!response.ok || !/^image\/(png|jpeg|gif|webp)$/.test(mime) || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel(); return null;
  }
  const chunks = [];
  let size = 0;
  for await (const bytes of response.body) {
    size += bytes.length;
    if (size > limit) return null;
    chunks.push(Buffer.from(bytes));
  }
  const data = Buffer.concat(chunks);
  const dimensions = imageDimensions(data);
  return dimensions && Math.max(dimensions.width, dimensions.height) <= 2048
    ? 'data:' + mime + ';base64,' + data.toString('base64') : null;
}

class AccountProfileReader {
  constructor({ client, authPath, fetchImpl }) {
    Object.assign(this, { client, authPath, fetchImpl });
  }
  async read(syncPicture = false) {
    if (this.pending) {
      await this.pending;
      if (!syncPicture) return this.value;
    }
    if (!syncPicture && this.expires > Date.now()) return this.value;
    this.pending = this.refresh(syncPicture).finally(() => { this.pending = null; });
    return this.pending;
  }
  async refresh(syncPicture) {
    let account, auth, claims;
    try { account = await this.client.readAccount(); } catch {}
    try {
      if ((await fs.stat(this.authPath)).size <= 256 * 1024) {
        auth = JSON.parse(await fs.readFile(this.authPath, 'utf8'));
        if (auth?.auth_mode === 'chatgpt') claims = decodeJwtPayload(auth.tokens?.id_token);
      }
    } catch {}
    const profile = claims?.['https://api.openai.com/profile'];
    const localEmail = emailAddress(claims?.email) || emailAddress(profile?.email);
    // An explicit signed-out/API-key response overrides older file credentials.
    const email = account === undefined ? localEmail : account?.type === 'chatgpt' ? emailAddress(account.email) || localEmail : null;
    let avatar = email && this.value?.email === email ? this.value.avatar : null;
    if (email && localEmail?.toLowerCase() === email.toLowerCase() && (!avatar || syncPicture)) {
      try {
        let picture = claims?.picture || profile?.picture;
        // A user may sync their profile picture when local sign-in metadata omits it.
        if (!picture && syncPicture && typeof auth.tokens?.access_token === 'string' && auth.tokens.access_token.length <= 32000) {
          const response = await this.fetchImpl('https://chatgpt.com/backend-api/wham/profiles/me', {
            headers: { Authorization: 'Bearer ' + auth.tokens.access_token }, credentials: 'omit', cache: 'no-store',
            redirect: 'error', signal: AbortSignal.timeout(4500)
          });
          picture = JSON.parse(await readBoundedText(response, 128 * 1024))?.profile?.profile_picture_url;
        }
        if (picture) avatar = await loadAvatar(picture, this.fetchImpl);
      } catch {}
    }
    this.expires = Date.now() + 60000;
    this.value = { email, avatar: avatar || null };
    return this.value;
  }
}
module.exports = { AccountProfileReader, loadAvatar };
