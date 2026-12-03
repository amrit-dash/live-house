// LED bar › Screen: screen sync controls. Built by ledbar.js (showPanel) with its helpers.
import { h, icon, slider, segmented, toast } from './components.js';
import { SENSITIVITY, REGIONS, STYLES, EDGES, DEFAULT_SCREEN, screenCapture } from '../drivers/zengge/screensync.js';

const SENS = Object.entries(SENSITIVITY).map(([id, v]) => ({ id, label: v.label }));

export function screenPanel({ draft, current, applyNow, apply, saveDraft }) {
  const m = draft.screen ||= { ...DEFAULT_SCREEN };
  for (const [k, v] of Object.entries(DEFAULT_SCREEN)) m[k] ??= v;
  const body = h('div.stack-lg');
  const running = () => current()?.kind === 'screen';

  const update = (patch, now = false) => {
    Object.assign(m, patch);
    saveDraft();
    if (running()) (now ? applyNow : apply)({ ...m });
  };

  const start = async () => {
    // Browsers only allow screen sharing straight from a click: ask here, the driver reuses it.
    if (!screenCapture.native) {
      try { await screenCapture.acquire(); }
      catch (err) { if (err?.name !== 'NotAllowedError') toast(`Couldn’t share the screen: ${err?.message || err}`, { kind: 'err' }); return; }
    }
    applyNow({ ...m });
    build();
  };
  const stop = () => {
    // Back to a plain colour close to what was showing; the capture stops with the mode.
    applyNow({ kind: 'colour', h: 32, s: 45 });
    screenCapture.release();
    build();
  };

  let shownOn = null, shownStyle = null;
  function build() {
    shownOn = running(); shownStyle = m.style;
    const style = segmented(STYLES, m.style, id => { update({ style: id }, true); build(); }, { label: 'Style' });
    const region = segmented(REGIONS, m.region, id => update({ region: id }, true), { label: 'Screen area', cls: 'seg-wrap' });
    const sens = segmented(SENS, m.sensitivity, id => update({ sensitivity: id }, true), { label: 'Sensitivity', cls: 'seg-wrap' });
    const edge = m.style === 'ambient' ? segmented(EDGES, m.edge, id => update({ edge: id }, true), { label: 'Edge' }) : null;
    const boost = slider({ label: 'Saturation boost', min: 0, max: 100, value: m.boost, format: v => `${v}%`, onInput: v => update({ boost: v }) });
    const on = running();
    const where = screenCapture.native
      ? 'Live House reads the main display (its own window is left out). macOS asks for Screen Recording permission the first time.'
      : 'Your browser asks which screen or window to share. Keep this tab open while it runs.';
    body.replaceChildren(
      h('section.card.music-setup',
        h('div.field-wrap', h('span.field-label', 'Style'), style,
          h('small.hint', m.style === 'ambient'
            ? 'The edge of the screen spreads across the bar, LED by LED, about 10 updates a second.'
            : 'The screen’s main colour, faded smoothly by the bar itself. Smoothest option.')),
        edge ? h('div.field-wrap', h('span.field-label', 'Edge'), edge) : null,
        h('div.field-wrap', h('span.field-label', 'Screen area'), region),
        h('div.field-wrap', h('span.field-label', 'Sensitivity'), sens,
          h('small.hint', 'Calm waits for bigger changes and fades slowly; Instant follows every change.')),
        boost,
        h('p.hint', `${where} Brightness follows the main slider.`),
        h('div.btn-row',
          h('button.btn.btn-primary', { type: 'button', onclick: start }, icon('play', { size: 16 }), on ? 'Restart screen sync' : 'Start screen sync'),
          on ? h('button.btn', { type: 'button', onclick: stop }, 'Stop') : null)),
    );
  }

  build();
  return {
    el: body,
    // Rebuild only when it starts/stops or the style changes, so a slider being dragged survives.
    sync: () => {
      const cur = current();
      if (cur?.kind === 'screen') Object.assign(m, cur);
      if (running() !== shownOn || m.style !== shownStyle) build();
    },
  };
}
