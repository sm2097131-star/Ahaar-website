// Original flat illustrations for the front page, drawn as inline SVG in the site's greens. No images are loaded from anywhere.
import { raw } from '../util.js';

const SKIN = ['#f3c9a0', '#d9a273', '#a86f47', '#7a4a2e'];

// a simple standing figure; (x, y) is where the feet touch the ground
function person({ x, y, s = 1, skin = SKIN[0], shirt = '#ffffff', pants = '#2f5d8a', hair = '#2a1c14', apron = '', hat = false, box = false, wave = false, flip = false }) {
  const eyes = `<circle cx="-8" cy="-178" r="2.6" fill="#2a1c14"/><circle cx="8" cy="-178" r="2.6" fill="#2a1c14"/><path d="M-7 -168 q7 8 14 0" stroke="#2a1c14" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
  return `<g transform="translate(${x} ${y}) scale(${flip ? -s : s} ${s})">
    <ellipse cx="0" cy="3" rx="38" ry="8" fill="#0b3d20" opacity=".16"/>
    <rect x="-17" y="-72" width="14" height="72" rx="7" fill="${pants}"/><rect x="3" y="-72" width="14" height="72" rx="7" fill="${pants}"/>
    <rect x="-26" y="-154" width="52" height="94" rx="22" fill="${shirt}"/>
    ${apron ? `<rect x="-18" y="-128" width="36" height="66" rx="13" fill="${apron}"/>` : ''}
    <path d="M-24 -136 q-14 28 -2 58" stroke="${shirt}" stroke-width="14" stroke-linecap="round" fill="none"/>
    ${wave ? `<path d="M24 -136 q26 -16 30 -52" stroke="${shirt}" stroke-width="14" stroke-linecap="round" fill="none"/><circle cx="54" cy="-190" r="8" fill="${skin}"/>` : `<path d="M24 -136 q${box ? '24 18 26 14' : '14 28 8 44'}" stroke="${shirt}" stroke-width="14" stroke-linecap="round" fill="none"/>`}
    <circle cx="0" cy="-178" r="25" fill="${skin}"/>
    <path d="M-26 -184 a26 26 0 0 1 52 0 q-26 -16 -52 0z" fill="${hair}"/>
    ${hat ? `<rect x="-24" y="-218" width="48" height="26" rx="12" fill="#fff"/><rect x="-27" y="-198" width="54" height="9" rx="4" fill="#f1f3f1"/>` : ''}
    ${eyes}
    ${box ? `<g transform="translate(18 -112)"><rect width="58" height="44" rx="8" fill="#f2a33a"/><rect y="0" width="58" height="12" rx="6" fill="#d98a1f"/><path d="M20 26 l7 7 l14 -14" stroke="#fff" stroke-width="4.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>` : ''}
  </g>`;
}

const tree = (x, y, s = 1, c = '#2e9a55') => `<g transform="translate(${x} ${y}) scale(${s})"><rect x="-6" y="-60" width="12" height="62" rx="5" fill="#8a5a3a"/><circle cx="0" cy="-92" r="40" fill="${c}"/><circle cx="-28" cy="-70" r="28" fill="${c}"/><circle cx="28" cy="-72" r="28" fill="${c}"/></g>`;
const cloud = (x, y, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})" fill="#fff" opacity=".92"><ellipse cx="0" cy="0" rx="62" ry="22"/><ellipse cx="-28" cy="-14" rx="30" ry="22"/><ellipse cx="22" cy="-20" rx="36" ry="26"/></g>`;

function bike({ x, y, s = 1 }) {
  return `<g transform="translate(${x} ${y}) scale(${s})">
    <ellipse cx="10" cy="3" rx="120" ry="9" fill="#0b3d20" opacity=".16"/>
    <circle cx="-62" cy="-40" r="40" fill="none" stroke="#1c2b3a" stroke-width="7"/><circle cx="82" cy="-40" r="40" fill="none" stroke="#1c2b3a" stroke-width="7"/>
    <circle cx="-62" cy="-40" r="5" fill="#1c2b3a"/><circle cx="82" cy="-40" r="5" fill="#1c2b3a"/>
    <path d="M-62 -40 L-14 -40 L26 -108 L68 -108 L82 -40 M-14 -40 L40 -40 L26 -108" stroke="#1b8a4b" stroke-width="8" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M60 -108 L72 -128 L98 -130" stroke="#1c2b3a" stroke-width="7" fill="none" stroke-linecap="round"/>
    <path d="M14 -112 h30" stroke="#1c2b3a" stroke-width="9" stroke-linecap="round"/>
    <g transform="translate(-86 -168)"><rect width="84" height="70" rx="12" fill="#1b8a4b"/><rect y="0" width="84" height="16" rx="8" fill="#136f3b"/><path d="M42 54 c-16 -10 -22 -22 -12 -30 c6 -5 12 -2 12 4 c0 -6 6 -9 12 -4 c10 8 4 20 -12 30z" fill="#fff"/></g>
    <rect x="20" y="-182" width="46" height="78" rx="22" fill="#f2a33a"/>
    <path d="M30 -166 q-18 22 6 52 l34 8" stroke="#f2a33a" stroke-width="14" stroke-linecap="round" fill="none"/>
    <path d="M40 -120 l26 62 l-10 20" stroke="#2f5d8a" stroke-width="15" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <circle cx="44" cy="-208" r="23" fill="${SKIN[1]}"/><path d="M20 -214 a24 24 0 0 1 48 0 q-24 -14 -48 0z" fill="#1b8a4b"/>
    <circle cx="54" cy="-208" r="2.5" fill="#2a1c14"/><path d="M52 -198 q7 7 13 0" stroke="#2a1c14" stroke-width="2.4" fill="none" stroke-linecap="round"/>
  </g>`;
}

// wide scene behind the headline
export function heroScene() {
  return raw(`<svg class="art-hero" viewBox="0 0 1440 760" preserveAspectRatio="xMidYMax slice" aria-hidden="true" focusable="false">
    <defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f0faf3"/><stop offset="1" stop-color="#cdeed8"/></linearGradient></defs>
    <rect width="1440" height="760" fill="url(#sky)"/>
    <circle cx="1190" cy="168" r="78" fill="#fff6cf"/><circle cx="1190" cy="168" r="50" fill="#ffe28f"/>
    ${cloud(230, 150, 1.1)}${cloud(720, 110, 0.8)}${cloud(1010, 250, 0.9)}${cloud(40, 330, 0.7)}
    <g fill="#bfe3cb"><rect x="90" y="410" width="96" height="220" rx="6"/><rect x="210" y="360" width="64" height="270" rx="6"/><rect x="300" y="440" width="120" height="190" rx="6"/><path d="M880 640 V470 a60 60 0 0 1 120 0 V640z"/><rect x="1030" y="420" width="90" height="220" rx="6"/><rect x="1140" y="470" width="130" height="170" rx="6"/><rect x="1290" y="400" width="70" height="240" rx="6"/></g>
    <g fill="#a6d9b5" opacity=".7"><rect x="108" y="440" width="12" height="16"/><rect x="140" y="440" width="12" height="16"/><rect x="108" y="480" width="12" height="16"/><rect x="140" y="480" width="12" height="16"/><rect x="226" y="400" width="12" height="16"/><rect x="246" y="400" width="12" height="16"/><rect x="226" y="440" width="12" height="16"/><rect x="246" y="440" width="12" height="16"/><rect x="1050" y="450" width="12" height="16"/><rect x="1080" y="450" width="12" height="16"/><rect x="1050" y="490" width="12" height="16"/><rect x="1080" y="490" width="12" height="16"/></g>
    <path d="M0 585 C220 525 430 545 650 585 S1110 625 1440 545 V760 H0Z" fill="#a5dcb2"/>
    <path d="M0 640 C300 580 570 660 860 620 S1250 580 1440 632 V760 H0Z" fill="#79c78a"/>
    ${tree(140, 640, 1.05, '#35a35e')}${tree(1290, 632, 1.2, '#2e9a55')}${tree(1380, 650, 0.8, '#43b06a')}
    <path d="M0 700 C300 650 700 712 1000 676 S1330 662 1440 692 V760 H0Z" fill="#4fae62"/>
    <path d="M0 735 C320 705 760 745 1100 720 S1360 712 1440 728 V760 H0Z" fill="#3f9a55"/>
    <g transform="translate(1010 690)"><rect x="-64" y="-96" width="128" height="96" rx="8" fill="#fff"/><path d="M-78 -92 L0 -148 L78 -92z" fill="#1b8a4b"/><rect x="-16" y="-58" width="32" height="58" rx="5" fill="#136f3b"/><path d="M0 -112 c-9 -6 -12 -13 -7 -17 c4 -3 7 -1 7 2 c0 -3 3 -5 7 -2 c5 4 2 11 -7 17z" fill="#fff"/><rect x="-52" y="-72" width="22" height="22" rx="4" fill="#cdeed8"/><rect x="30" y="-72" width="22" height="22" rx="4" fill="#cdeed8"/></g>
    ${person({ x: 360, y: 712, s: 1.18, shirt: '#ffffff', apron: '#1b8a4b', pants: '#33475b', hat: true, box: true, skin: SKIN[1] })}
    ${person({ x: 520, y: 722, s: 1.1, shirt: '#f2a33a', pants: '#2f5d8a', skin: SKIN[2], hair: '#1a110c', wave: true, flip: true })}
    ${bike({ x: 1210, y: 722, s: 1.12 })}
    ${person({ x: 800, y: 716, s: 0.78, shirt: '#1f9d8f', pants: '#33475b', skin: SKIN[0], hair: '#2a1c14', wave: true })}
  </svg>`);
}

const frame = (inner) => raw(`<svg class="art-panel" viewBox="0 0 520 420" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">${inner}</svg>`);

export function donorScene() {
  return frame(`
    <rect width="520" height="420" fill="#d5f0de"/><circle cx="420" cy="90" r="46" fill="#fff3c4"/>
    <rect x="0" y="300" width="520" height="120" fill="#a9dcb4"/><rect x="40" y="250" width="440" height="30" rx="8" fill="#136f3b"/><rect x="60" y="280" width="400" height="140" fill="#1b8a4b"/>
    <g><rect x="90" y="190" width="100" height="62" rx="10" fill="#c7cfd6"/><rect x="82" y="182" width="116" height="16" rx="8" fill="#9aa5ae"/><path d="M112 168 q-10 -20 0 -34 q10 -14 0 -30 M144 168 q-10 -20 0 -34 q10 -14 0 -30 M176 168 q-10 -20 0 -34 q10 -14 0 -30" stroke="#fff" stroke-width="6" fill="none" stroke-linecap="round" opacity=".9"/></g>
    <g><rect x="215" y="206" width="76" height="46" rx="10" fill="#f2a33a"/><rect x="215" y="206" width="76" height="14" rx="7" fill="#d98a1f"/><path d="M238 236 l9 9 l17 -17" stroke="#fff" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>
    ${person({ x: 380, y: 330, s: 0.95, shirt: '#ffffff', apron: '#136f3b', pants: '#33475b', hat: true, skin: SKIN[1], wave: true })}
    <g transform="translate(60 60)"><rect width="150" height="46" rx="23" fill="#fff"/><circle cx="26" cy="23" r="12" fill="#1b8a4b"/><path d="M20 23 l5 5 l9 -10" stroke="#fff" stroke-width="3.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/><rect x="48" y="14" width="80" height="8" rx="4" fill="#cdeed8"/><rect x="48" y="28" width="56" height="8" rx="4" fill="#e5f5ea"/></g>`);
}

export function courierScene() {
  return frame(`
    <rect width="520" height="420" fill="#d5f0de"/><circle cx="90" cy="90" r="42" fill="#fff3c4"/>${cloud(360, 80, 0.8)}
    <path d="M0 262 C120 232 240 262 360 244 S470 236 520 250 V420 H0Z" fill="#a9dcb4"/>
    <rect x="0" y="318" width="520" height="102" fill="#4a5b52"/><g fill="#fff" opacity=".8"><rect x="20" y="364" width="50" height="7" rx="3"/><rect x="120" y="364" width="50" height="7" rx="3"/><rect x="220" y="364" width="50" height="7" rx="3"/><rect x="320" y="364" width="50" height="7" rx="3"/><rect x="420" y="364" width="50" height="7" rx="3"/></g>
    <path d="M70 196 C150 140 230 230 300 170 S410 130 452 176" stroke="#1b8a4b" stroke-width="5" stroke-dasharray="10 9" fill="none" stroke-linecap="round"/>
    <g transform="translate(70 196)"><circle r="14" fill="#f2a33a"/><circle r="5" fill="#fff"/></g>
    <g transform="translate(452 176)"><path d="M0 0 c-20 -22 -24 -46 0 -58 c24 12 20 36 0 58z" fill="#1b8a4b"/><circle cy="-40" r="8" fill="#fff"/></g>
    ${bike({ x: 270, y: 372, s: 0.98 })}`);
}

export function hubScene() {
  return frame(`
    <rect width="520" height="420" fill="#d5f0de"/><circle cx="430" cy="84" r="42" fill="#fff3c4"/>${cloud(120, 90, 0.9)}
    <rect x="0" y="330" width="520" height="90" fill="#79c78a"/>
    <g transform="translate(260 330)"><rect x="-150" y="-170" width="300" height="170" rx="10" fill="#fff"/><path d="M-170 -166 L0 -250 L170 -166z" fill="#1b8a4b"/><rect x="-30" y="-100" width="60" height="100" rx="8" fill="#136f3b"/><rect x="-124" y="-132" width="62" height="52" rx="8" fill="#cdeed8"/><rect x="62" y="-132" width="62" height="52" rx="8" fill="#cdeed8"/><path d="M0 -196 c-16 -10 -22 -22 -12 -29 c7 -5 12 -1 12 5 c0 -6 5 -10 12 -5 c10 7 4 19 -12 29z" fill="#fff"/></g>
    ${person({ x: 100, y: 396, s: 0.78, shirt: '#f2a33a', pants: '#33475b', skin: SKIN[2], wave: true })}
    ${person({ x: 430, y: 398, s: 0.72, shirt: '#1f9d8f', pants: '#2f5d8a', skin: SKIN[0], wave: true, flip: true })}
    <g transform="translate(340 60)" fill="#f2a33a" opacity=".95"><path d="M0 0 c-12 -8 -16 -18 -9 -23 c5 -4 9 -1 9 3 c0 -4 4 -7 9 -3 c7 5 3 15 -9 23z"/></g>`);
}

export const checkIcons = {
  hands: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M16 30 c0 -8 2 -14 5 -14 s2 5 2 8 M23 24 c0 -6 1 -12 4 -12 s2 6 2 10 M29 22 c0 -4 1 -8 4 -8 s1 6 1 10 c0 8 -4 12 -9 12 h-4 c-5 0 -9 -4 -9 -8" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
  clock: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><circle cx="24" cy="25" r="12" stroke="#1b8a4b" stroke-width="3" fill="none"/><path d="M24 18 v8 l5 3" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>'),
  temp: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M21 28 V13 a3 3 0 0 1 6 0 V28 a6 6 0 1 1 -6 0z" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linejoin="round"/><circle cx="24" cy="32" r="3" fill="#1b8a4b"/></svg>'),
  eye: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M9 24 c5 -8 11 -11 15 -11 s10 3 15 11 c-5 8 -11 11 -15 11 s-10 -3 -15 -11z" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linejoin="round"/><circle cx="24" cy="24" r="4.5" fill="#1b8a4b"/></svg>'),
  key: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><rect x="12" y="19" width="24" height="16" rx="4" stroke="#1b8a4b" stroke-width="3" fill="none"/><path d="M17 19 v-3 a7 7 0 0 1 14 0 v3" stroke="#1b8a4b" stroke-width="3" fill="none"/><circle cx="24" cy="27" r="2.5" fill="#1b8a4b"/></svg>'),
  box: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M12 18 l12 -6 l12 6 v14 l-12 6 l-12 -6z M12 18 l12 6 l12 -6 M24 24 v14" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linejoin="round"/></svg>'),
  pin: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M24 38 c-8 -9 -11 -14 -11 -19 a11 11 0 0 1 22 0 c0 5 -3 10 -11 19z" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linejoin="round"/><circle cx="24" cy="19" r="4" fill="#1b8a4b"/></svg>'),
  doc: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M15 12 h14 l6 6 v18 h-20z M29 12 v6 h6 M20 25 h10 M20 31 h10" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linejoin="round" stroke-linecap="round"/></svg>'),
  camera: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M12 19 h6 l3 -4 h6 l3 4 h6 v16 h-24z" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linejoin="round"/><circle cx="24" cy="27" r="5" stroke="#1b8a4b" stroke-width="3" fill="none"/></svg>'),
  shield: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M24 11 l11 4 v9 c0 7 -5 11 -11 14 c-6 -3 -11 -7 -11 -14 v-9z M19 24 l4 4 l7 -8" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linejoin="round" stroke-linecap="round"/></svg>'),
  home: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M11 24 l13 -11 l13 11 M15 22 v14 h18 v-14 M21 36 v-8 h6 v8" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linejoin="round" stroke-linecap="round"/></svg>'),
  heart: raw('<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="#d5f0de"/><path d="M24 36 c-11 -7 -13 -13 -9 -17 c3 -3 7 -1 9 2 c2 -3 6 -5 9 -2 c4 4 2 10 -9 17z" stroke="#1b8a4b" stroke-width="3" fill="none" stroke-linejoin="round"/></svg>'),
};
