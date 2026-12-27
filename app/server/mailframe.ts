// The one look of peppermint's mail: the morning briefing, a new piece to subscribers and a notification all sit in
// this frame. (The question to an office, case-routes.ts, stays a plain personal letter.)
// Built for the strictest reader: a fixed 600px table skeleton (Outlook lays out with Word), every style inline (the
// Gmail app shows no <style> for IMAP accounts), the <style> block only adds dark mode and phone padding. Pictures and
// charts travel inside the message by Content-ID (peppermint sits behind a login, links to images would not load),
// photos as JPEG (Outlook shows no WebP), charts and the header as PNG at twice their size, on their own paper so
// Gmail's dark mode, which recolours the HTML but not images, cannot make them unreadable. Gmail clips HTML over
// 102 KB, so the weight is in the pictures, not the markup. Only a subscriber's photo is linked by URL: it is public.

export const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
export const C = { bg: "#e8f7ec", card: "#f7fdf8", ink: "#0f2a1b", muted: "#4c6b58", rule: "#c2e2cc", mint: "#12804c", soft: "#c9f0d8", track: "#daf1e1" };
export const DISPLAY = `ui-rounded,'SF Pro Rounded',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
export const BODY = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
export const type = (size: number, weight: number, color: string, lh = 1.5, family = BODY) => `font-family:${family};font-size:${size}px;line-height:${lh};font-weight:${weight};color:${color}`;
export const TABLE = `role="presentation" cellpadding="0" cellspacing="0" border="0"`;
export const GAP = `<tr><td height="14" style="font-size:0;line-height:0">&nbsp;</td></tr>`;
export const card = (inner: string, cls = "card", bg = C.card) => `<tr><td class="${cls}" style="background:${bg};border:1px solid ${C.rule};border-radius:20px">${inner}</td></tr>${GAP}`;
/** A button that is a table cell, so Outlook draws it too. */
export const button = (href: string, label: string) => `<table ${TABLE}><tr><td class="btn" align="center" style="background:${C.mint};border-radius:14px"><a href="${esc(href)}" style="display:inline-block;padding:14px 26px;${type(16, 700, "#ffffff", 1.2)};text-decoration:none">${esc(label)}</a></td></tr></table>`;

/** The whole document. `preview` is the hidden line a mail list shows after the subject; `rows` are `<tr>`s of the 600px table. */
export function frame(o: { lang: string; title: string; preview: string; rows: string[] }): string {
  return `<!doctype html>
<html lang="${o.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(o.title)}</title>
<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
a{color:${C.mint}}
@media (prefers-color-scheme:dark){
.bg{background:#071a10!important}.card{background:#0d2618!important;border-color:#1d4029!important}.callout{background:#134a2c!important;border-color:#1d4029!important}
.tile,.track{background:#123220!important}.fill{background:#5fe39b!important}
.ink,.ink a,a.ink{color:#ddf7e6!important}.muted,a.muted{color:#8db39b!important}.accent,a.accent{color:#5fe39b!important}
.btn{background:#5fe39b!important}.btn a{color:#04160b!important}}
@media (max-width:480px){.pad{padding-left:18px!important;padding-right:18px!important}.outer{padding:12px 8px!important}}
</style></head>
<body class="bg" style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(o.preview.slice(0, 140))}</div>
<table ${TABLE} width="100%" class="bg" bgcolor="${C.bg}" style="background:${C.bg}"><tr><td class="outer" align="center" style="padding:24px 12px">
<table ${TABLE} width="600" style="width:100%;max-width:600px">
${o.rows.join("\n")}
</table></td></tr></table></body></html>`;
}
