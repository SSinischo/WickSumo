// Lobby UI: player list + match settings form (shared by local and online lobbies).
import { SETTINGS_SCHEMA, WEIGHT_NAMES, colorHex, MAX_PLAYERS, displayMult } from '../shared/config.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const mult = (key) => (v) => `${+displayMult(key, +v).toFixed(2)}×`;
const fmtDuration = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);

const LABELS = {
  arena: { title: 'Arena', opts: { classic: 'Classic', hole: 'Hole', hex: 'Hex' } },
  shrink: { title: 'Collapse', opts: { zones: 'Zones', continuous: 'Continuous' } },
  obstacleFreq: { title: 'Obstacles', fmt: (v) => (+v ? `${+(+v).toFixed(2)}×` : 'Off') },
  obstacleSize: { title: 'Obstacle size', fmt: (v) => `${+(+v).toFixed(2)}×` },
  obstacleLife: { title: 'Obstacle duration', fmt: (v) => `${v}s` },
  obstacleBounce: { title: 'Obstacle bounce', fmt: (v) => (+v ? `${+(+v).toFixed(2)}×` : 'None') },
  size: { title: 'Size', fmt: (v) => `${(+v).toFixed(2).replace(/0$/, '')}×` },
  lives: { title: 'Lives', fmt: (v) => String(v) },
  hexRespawn: { title: 'Tile respawn', fmt: (v) => `${v}s` },
  shrinkTime: { title: 'Shrink time', fmt: (v) => (+v > 0 ? fmtDuration(+v) : '∞') },
  damage: { title: 'Damage %' },
  damageMult: { title: 'Damage multiplier', fmt: mult('damageMult') },
  rehitDelay: { title: 'Re-hit delay', fmt: (v) => (+v ? `${+(+v).toFixed(2)}s` : 'Off') },
  byFreq: { title: 'Baba Yaga', fmt: (v) => (+v ? `${+(+v).toFixed(2)}×` : 'Off') },
  dashSpeed: { title: 'Dash speed', fmt: mult('dashSpeed') },
  dashDamage: { title: 'Dash damage', fmt: mult('dashDamage') },
  dashChargeTime: { title: 'Dash charge time', fmt: (v) => `${+(+v).toFixed(2)}s` },
  dashChargeMax: { title: 'Max charge power', fmt: (v) => `${Math.round(+v * 100)}%` },
  dashCooldown: { title: 'Dash cooldown', fmt: (v) => `${+(+v).toFixed(2)}s` },
  dodgeSpeed: { title: 'Dodge speed', fmt: (v) => `${+(+v).toFixed(2)}×` },
  dodgeCooldown: { title: 'Dodge cooldown', fmt: (v) => `${+(+v).toFixed(2)}s` },
  bounce: { title: 'Contact bounce', fmt: (v) => (+v ? `${+(+v).toFixed(2)}×` : 'Off') },
  respawn: { title: 'Respawn', opts: { roll: 'Roll in', drop: 'Drop in' } },
  dropShock: { title: 'Landing shockwave', fmt: (v) => (+v ? `${+(+v).toFixed(2)}×` : 'Off') },
};
// Settings grouped by theme; each group gets a heading in the form.
const GROUPS = [
  { title: 'Map', keys: ['arena', 'shrink', 'size', 'shrinkTime', 'hexRespawn'] },
  { title: 'Rules', keys: ['lives', 'damage', 'rehitDelay', 'respawn', 'dropShock'] },
  { title: 'Power-ups', keys: ['byFreq'] },
  { title: 'Hazards', keys: ['obstacleFreq', 'obstacleSize', 'obstacleLife', 'obstacleBounce'] },
  { title: 'Dash', keys: ['dashSpeed', 'dashDamage', 'dashChargeTime', 'dashChargeMax', 'dashCooldown'] },
  { title: 'Dodge & contact', keys: ['dodgeSpeed', 'dodgeCooldown', 'bounce'] },
];
const ORDER = GROUPS.flatMap((g) => g.keys);
// Settings drawn in the same row as another one (a slider beside a toggle).
const COMPANIONS = { damage: 'damageMult' };
// Settings that only apply while another setting is enabled.
const NEEDS = { obstacleSize: 'obstacleFreq', obstacleLife: 'obstacleFreq', obstacleBounce: 'obstacleFreq', rehitDelay: 'damage' };
const HINTS = {
  obstacleFreq: {
    _: 'Pillars telegraph, rise (popping anyone standing there), stay a while, then sink. Frequency controls how many and how often; 0 turns them off.',
  },
  obstacleBounce: { _: 'How much of a player\u2019s momentum an obstacle reflects back when hit: 0× stops them dead, 1× is a mirror bounce, 3× launches them away.' },
  shrinkTime: { _: 'How long until the arena has fully shrunk, with the last collapse step landing at that time. Sudden death follows 20s later. Slide all the way right for infinite: the arena never shrinks.' },
  byFreq: {
    _: 'A rare golden power-up. At the top frequency a new one appears roughly every 7 seconds; 0 turns it off.',
  },
  dashDamage: { _: 'Damage multiplier when a Dash rams someone.' },
  rehitDelay: {
    _: 'Rolling someone along (dribbling them with constant light bumps) deals no damage: after two balls touch, they must stay apart this long before rolling into each other hurts again. Dashes and Baba Yaga always hurt. 0 turns this off.',
  },
  dashChargeTime: { _: 'How long to hold Dash for a full charge. Tapping still dashes after a 200ms delay.' },
  dashChargeMax: { _: 'Damage and knockback of a fully charged Dash (a tap is 100%). A charge also makes the dash last longer: each extra 1× of power adds 2.5× to its duration, so a 3× charge goes 6× as far.' },
  dodgeSpeed: { _: 'How fast the sidestep is. A dodge carries no momentum, so it never rams.' },
  bounce: { _: 'Extra push-apart when two balls collide, so they don\u2019t stay stuck rolling together.' },
  respawn: {
    roll: 'After losing a life you roll back in from the edge.',
    drop: 'After losing a life you fall in from above and can steer where you land.',
  },
  dropShock: { _: 'Landing from a drop-in knocks nearby players back.' },
  arena: {
    classic: 'The octagon shrinks inward from its edges.',
    hole: 'A hole opens in the centre and grows outward.',
    hex: 'Hex tiles crumble under your weight, then respawn.',
  },
  damage: {
    true: 'Hits raise your %, and higher % means you fly further. The multiplier scales damage from hits.',
    false: 'Everyone stays at 50% the whole match.',
  },
};

export class SettingsForm {
  constructor(root, onChange) {
    this.root = root;
    this.onChange = onChange;
    this.inputs = {};
    this.build();
  }

  // A range input with a read-out. Settings with an "infinite" value get one extra notch at the far right.
  _slider(key) {
    const spec = SETTINGS_SCHEMA[key];
    const lab = LABELS[key];
    const step = spec.step || 1;
    const hasInf = spec.infinite !== undefined;
    const toValue = (raw) => (hasInf && raw > spec.max ? spec.infinite : raw);
    const row = document.createElement('div');
    row.className = 'slider-row';
    const inp = document.createElement('input');
    inp.type = 'range';
    inp.setAttribute('aria-label', lab.title);
    inp.min = spec.min;
    inp.max = hasInf ? spec.max + step : spec.max;
    inp.step = step;
    const out = document.createElement('output');
    inp.addEventListener('input', () => {
      const v = toValue(Number(inp.value));
      out.textContent = lab.fmt(v);
      this._set(key, v, true);
    });
    inp.addEventListener('change', () => this._set(key, toValue(Number(inp.value))));
    row.append(inp, out);
    row.input = inp;
    row.output = out;
    row.setValue = (v) => {
      if (document.activeElement !== inp) inp.value = hasInf && v === spec.infinite ? spec.max + step : v;
      out.textContent = lab.fmt(v);
    };
    return row;
  }

  build() {
    const r = this.root;
    r.innerHTML = '';
    this.headings = [];
    for (const group of GROUPS) {
      const heading = document.createElement('div');
      heading.className = 'set-group';
      heading.textContent = group.title;
      r.append(heading);
      this.headings.push({ heading, keys: group.keys });
      for (const key of group.keys) this._buildRow(r, key);
    }
  }

  _buildRow(r, key) {
    const spec = SETTINGS_SCHEMA[key];
    const lab = LABELS[key];
    const label = document.createElement('span');
    label.className = 'set-label';
    label.textContent = lab.title;
    let ctl;
    if (spec.type === 'enum') {
      ctl = document.createElement('div');
      ctl.className = 'seg';
      for (const v of spec.values) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = lab.opts[v];
        b.dataset.v = v;
        b.addEventListener('click', () => this._set(key, v));
        ctl.appendChild(b);
      }
    } else if (spec.type === 'bool') {
      ctl = document.createElement('div');
      const t = document.createElement('input');
      t.type = 'checkbox';
      t.setAttribute('aria-label', lab.title);
      t.className = 'toggle';
      t.addEventListener('change', () => this._set(key, t.checked));
      ctl.appendChild(t);
      ctl.input = t;
      const companion = COMPANIONS[key];
      if (companion) {
        ctl.className = 'toggle-row';
        const slider = this._slider(companion);
        slider.title = LABELS[companion].title;
        ctl.appendChild(slider);
        this.inputs[companion] = { ctl: slider, spec: SETTINGS_SCHEMA[companion] };
      }
    } else {
      ctl = this._slider(key);
    }
    r.append(label, ctl);
    const hint = document.createElement('div');
    hint.className = 'set-hint';
    r.append(hint);
    this.inputs[key] = { label, ctl, hint, spec };
  }

  _set(key, v, live) {
    if (!this.editable) return;
    this.values = { ...this.values, [key]: v };
    this.update(this.values, this.editable);
    this.onChange(key, v, live);
  }

  update(settings, editable) {
    this.values = { ...settings };
    this.editable = editable;
    for (const key of ORDER) {
      const { label, ctl, hint, spec } = this.inputs[key];
      const v = settings[key];
      const hidden =
        (key === 'hexRespawn' && settings.arena !== 'hex') ||
        (key === 'dropShock' && settings.respawn !== 'drop') ||
        (NEEDS[key] && !settings[NEEDS[key]]);
      label.style.display = ctl.style.display = hidden ? 'none' : '';
      this.inputs[key].hidden = hidden;
      if (spec.type === 'enum') {
        for (const b of ctl.children) {
          b.classList.toggle('on', b.dataset.v === v);
          b.disabled = !editable;
        }
      } else if (spec.type === 'bool') {
        ctl.input.checked = !!v;
        ctl.input.disabled = !editable;
        const companion = COMPANIONS[key];
        if (companion) {
          const slider = this.inputs[companion].ctl;
          slider.setValue(settings[companion]);
          slider.input.disabled = !editable || !v;
          slider.classList.toggle('off', !v);
        }
      } else {
        ctl.setValue(v);
        ctl.input.disabled = !editable;
      }
      const h = HINTS[key] ? HINTS[key][String(v)] ?? HINTS[key]._ : '';
      hint.textContent = h || '';
      hint.style.display = h && !hidden ? '' : 'none';
    }
    for (const { heading, keys } of this.headings) heading.style.display = keys.every((k) => this.inputs[k].hidden) ? 'none' : '';
  }
}

export function renderPlayers(listEl, { members, youId, hostId, editable, onEdit, onRemove, onCycleBot }) {
  const prev = new Set([...listEl.querySelectorAll('[data-id]')].map((e) => e.dataset.id));
  listEl.innerHTML = '';
  const players = members.filter((m) => !m.spectator);
  const specs = members.filter((m) => m.spectator);
  for (const m of [...players, ...specs]) {
    const li = document.createElement('li');
    li.className = 'player-row' + (m.id === youId ? ' me' : '') + (m.connected === false ? ' offline' : '');
    li.dataset.id = m.id;
    if (prev.has(m.id)) li.style.animation = 'none';
    const dot = `<span class="p-dot" style="background:${colorHex(m.color)}"></span>`;
    const sub = m.bot ? `Bot · ${WEIGHT_NAMES[m.weight]}` : `${WEIGHT_NAMES[m.weight]}${m.connected === false ? ' · offline' : ''}`;
    let tags = '';
    if (m.id === hostId) tags += '<span class="tag host">Host</span>';
    if (m.spectator) tags += '<span class="tag spec">Spectator</span>';
    else if (!m.bot && m.ready && m.id !== hostId) tags += '<span class="tag ready">Ready</span>';
    li.innerHTML = `${dot}<div class="p-main"><span class="p-name">${esc(m.name)}${m.id === youId ? ' <span class="muted">(you)</span>' : ''}</span><span class="p-sub">${sub}</span></div>${tags}`;
    if (m.bot) {
      const b = document.createElement(editable ? 'button' : 'span');
      b.className = `tag ${m.bot}`;
      b.textContent = m.bot;
      if (editable) {
        b.title = 'Change difficulty';
        b.addEventListener('click', () => onCycleBot(m));
      }
      li.appendChild(b);
    }
    if (m.id === youId) {
      const e = document.createElement('button');
      e.className = 'row-edit';
      e.textContent = 'Edit';
      e.addEventListener('click', onEdit);
      li.appendChild(e);
    } else if (editable) {
      const x = document.createElement('button');
      x.className = 'row-x';
      x.textContent = '×';
      x.title = m.bot ? 'Remove bot' : 'Kick player';
      x.addEventListener('click', () => onRemove(m));
      li.appendChild(x);
    }
    listEl.appendChild(li);
  }
  return players.length;
}

export { MAX_PLAYERS };
