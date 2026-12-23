// Turning pasted text into something fetchable. No DOM.

/** Returns a direct image URL, or null when the text is not a web address. */
export function imageUrl(text) {
  const raw = text.trim();
  if (!raw || /\s/.test(raw)) return null;
  if (/^data:image\//i.test(raw)) return raw;
  let url;
  try {
    url = new URL(/^[\w-]+(\.[\w-]+)+\//.test(raw) ? `https://${raw}` : raw);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  // Share links point at a web page; these are the addresses of the file itself
  if (url.hostname === 'drive.google.com') {
    const id = url.pathname.match(/\/d\/([\w-]+)/)?.[1] ?? url.searchParams.get('id');
    if (id) return `https://lh3.googleusercontent.com/d/${encodeURIComponent(id)}=w2048`;
  }
  if (/^(www\.)?dropbox\.com$/.test(url.hostname)) url.hostname = 'dl.dropboxusercontent.com';
  return url.href;
}

/** Public image proxy for hosts that send no CORS headers. Only used after the user agrees. */
export const proxied = (url) => `https://images.weserv.nl/?url=${encodeURIComponent(url)}&w=2048&we`;

export function nameFromUrl(url) {
  if (url.startsWith('data:')) return 'image';
  const last = new URL(url).pathname.split('/').pop();
  try { return decodeURIComponent(last) || 'image'; } catch { return last || 'image'; }
}
