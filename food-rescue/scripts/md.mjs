// Tiny Markdown-to-HTML renderer for the generated reports: headings, paragraphs, lists, tables, fenced code, quotes,
// inline code, bold, italics and links. Input is trusted (written by the report script), but text is still escaped.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const inline = (s) => {
  const codes = [];
  let t = esc(s).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  t = t
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:]|$)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => `<a href="${href.startsWith('#') || /^https?:/.test(href) ? href : '#'}">${text}</a>`);
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
};

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function renderMarkdown(md, { idPrefix = '' } = {}) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = line.match(/^```(\w*)/);
    if (fence) {
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { out.push(`<h${h[1].length} id="${idPrefix}${slug(h[2])}">${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    if (/^---+$/.test(line.trim())) { out.push('<hr>'); i++; continue; }
    if (line.startsWith('|') && lines[i + 1]?.match(/^\|[\s:|-]+\|$/)) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : ''));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(cells(lines[i++]));
      const td = (tag, c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${inline(c)}</${tag}>`;
      out.push(`<div class="tw"><table><thead><tr>${head.map((c, k) => td('th', c, k)).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, k) => td('td', c, k)).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${buf.map(inline).join('<br>')}</blockquote>`);
      continue;
    }
    const li = line.match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
    if (li) {
      const ordered = /\d/.test(li[2]);
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*]|\d+\.)\s+(.*)$/);
        if (m) { items.push(m[3]); i++; } else if (/^\s{2,}\S/.test(lines[i]) && items.length) { items[items.length - 1] += ' ' + lines[i].trim(); i++; } else break;
      }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((x) => `<li>${inline(x)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\||>|---+$)/.test(lines[i]) && !/^(\s*)([-*]|\d+\.)\s+/.test(lines[i])) buf.push(lines[i++]);
    out.push(`<p>${inline(buf.join(' '))}</p>`);
  }
  return out.join('\n');
}

// One self-contained page: sidebar navigation, light/dark, print-friendly.
export function renderPage({ title, subtitle, sections }) {
  const nav = sections.map((s) => `<a href="#${s.id}">${esc(s.label)}</a>`).join('');
  const body = sections.map((s) => `<section id="${s.id}">${renderMarkdown(s.md, { idPrefix: s.id + '-' })}</section>`).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{--bg:#fbfaf7;--panel:#fff;--ink:#1d2320;--mute:#5d6862;--line:#e3e1d8;--accent:#2f6b4f;--code:#f2f0e8;--warn:#9a5b00}
@media (prefers-color-scheme:dark){:root{--bg:#141815;--panel:#1b211d;--ink:#e8ece9;--mute:#9aa6a0;--line:#2c352f;--accent:#7cc7a0;--code:#222a25;--warn:#e0a84a}}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.layout{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh}
nav{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;padding:24px 16px;border-right:1px solid var(--line);background:var(--panel)}
nav b{display:block;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--mute);margin:0 8px 12px}
nav a{display:block;padding:7px 10px;border-radius:6px;color:var(--ink);text-decoration:none;font-size:14px}
nav a:hover{background:var(--code)}
main{padding:32px clamp(16px,4vw,56px) 80px;max-width:1040px}
header.top{margin-bottom:8px}header.top h1{margin:0 0 4px;font-size:30px}header.top p{margin:0;color:var(--mute)}
section{padding-top:28px;margin-top:28px;border-top:1px solid var(--line)}section:first-of-type{border-top:0;margin-top:8px}
h1{font-size:26px;line-height:1.25}h2{font-size:21px;margin-top:2em}h3{font-size:17px;margin-top:1.6em}h4{font-size:15px}
a{color:var(--accent)}code{background:var(--code);padding:1px 5px;border-radius:4px;font:13px ui-monospace,SFMono-Regular,Consolas,monospace}
pre{background:var(--code);padding:14px 16px;border-radius:8px;overflow:auto}pre code{background:none;padding:0}
.tw{overflow-x:auto;margin:14px 0}table{border-collapse:collapse;width:100%;font-size:14px}
th,td{padding:7px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}th{background:var(--panel);font-weight:600;white-space:nowrap}
blockquote{margin:14px 0;padding:10px 16px;border-left:3px solid var(--accent);background:var(--panel);color:var(--mute)}
@media (max-width:820px){.layout{display:block}nav{position:static;height:auto;display:flex;flex-wrap:wrap;gap:4px;border-right:0;border-bottom:1px solid var(--line)}nav b{width:100%}}
@media print{nav{display:none}.layout{display:block}section{break-inside:avoid-page}}
</style></head><body><div class="layout"><nav><b>Ahaar reports</b>${nav}</nav>
<main><header class="top"><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></header>
${body}
</main></div></body></html>`;
}
