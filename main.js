const { Plugin, ItemView, PluginSettingTab, Setting } = require('obsidian');

/* ==================== MUSIC CORE ==================== */
const NOTES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];

const CHORD_TYPES = [
    { suffix: '',     label: 'Major', intervals: [0,4,7] },
    { suffix: 'm',    label: 'Minor', intervals: [0,3,7] },
    { suffix: '7',    label: '7',     intervals: [0,4,7,10] },
    { suffix: 'm7',   label: 'm7',    intervals: [0,3,7,10] },
    { suffix: 'maj7', label: 'maj7',  intervals: [0,4,7,11] },
    { suffix: '6',    label: '6',     intervals: [0,4,7,9] },
    { suffix: 'm6',   label: 'm6',    intervals: [0,3,7,9] },
    { suffix: 'sus2', label: 'sus2',  intervals: [0,2,7] },
    { suffix: 'sus4', label: 'sus4',  intervals: [0,5,7] },
    { suffix: 'add9', label: 'add9',  intervals: [0,2,4,7] },
    { suffix: 'dim',  label: 'dim',   intervals: [0,3,6] },
    { suffix: 'm7b5', label: 'm7b5',  intervals: [0,3,6,10] },
    { suffix: 'dim7', label: 'dim7',  intervals: [0,3,6,9] },
    { suffix: 'aug',  label: 'aug',   intervals: [0,4,8] },
    { suffix: '5',    label: '5',     intervals: [0,7] },
];

const TUNINGS = {
    ukulele: [
        { name: 'Standard (GCEA)',   pcs: [7,0,4,9] },
        { name: 'Baritone (DGBE)',   pcs: [2,7,11,4] },
        { name: 'D tuning (ADF#B)',  pcs: [9,2,6,11] },
    ],
    guitar: [
        { name: 'Standard (EADGBE)', pcs: [4,9,2,7,11,4] },
        { name: 'Drop D (DADGBE)',   pcs: [2,9,2,7,11,4] },
        { name: 'Open G (DGDGBD)',   pcs: [2,7,2,7,11,2] },
        { name: 'Open D (DADF#AD)',  pcs: [2,9,2,6,9,2] },
        { name: 'Half step down',    pcs: [3,8,1,6,10,3] },
        { name: 'Whole step down',   pcs: [2,7,0,5,10,2] },
    ],
};

const chordPcs = (root, type) => type.intervals.map(i => (root + i) % 12);

function generateVoicings(tuning, target, filters) {
    filters = filters || {};
    const n = tuning.length;
    const span = Math.max(1, Math.min(filters.maxSpan || 3, 7));
    const maxFret = Math.max(3, Math.min(filters.maxFret || 14, 15));
    const minSounding = Math.max(2, Math.min(filters.minSounding || Math.max(3, n - 2), n));
    const lowMutePenalty = (n <= 4) ? 6 : 2;
    const targetSet = new Set(target);
    const seen = new Set(), out = [];

    for (let base = 0; base <= 12; base++) {
        const options = tuning.map(() => {
            const list = ['x', 0];
            for (let f = base; f <= Math.min(base + span - 1, maxFret); f++) list.push(f);
            return list;
        });
        const cur = new Array(n).fill('x');
        (function rec(si) {
            if (out.length > 600) return;
            if (si === n) {
                const sounding = cur.filter(f => f !== 'x');
                if (sounding.length < minSounding) return;
                const ft = sounding.filter(f => f > 0);
                if (ft.length > 4) return;
                const set = new Set(cur.map((f, i) => f === 'x' ? null : (tuning[i] + f) % 12).filter(v => v !== null));
                for (const cp of targetSet) if (!set.has(cp)) return;
                for (const sp of set) if (!targetSet.has(sp)) return;
                const key = cur.join(',');
                if (seen.has(key)) return;
                seen.add(key);
                const mn = ft.length ? Math.min(...ft) : 0;
                const mx = ft.length ? Math.max(...ft) : 0;
                // span counts the frets a shape covers (span 4 = e.g. frets 2..5),
                // so frets 2..6 cover five frets and must be rejected at span 4
                if (mx - mn + 1 > span) return;
                let mutePenalty = 0, opens = 0;
                const mutedIdx = [], soundIdx = [];
                cur.forEach((f, idx) => {
                    if (f === 'x') { mutePenalty += (idx === 0 ? lowMutePenalty : 4); mutedIdx.push(idx); }
                    else { if (f === 0) opens++; soundIdx.push(idx); }
                });
                if (filters.noMutes && mutedIdx.length) return;
                if (filters.noInteriorMutes && mutedIdx.length) {
                    const lo = Math.min(...soundIdx), hi = Math.max(...soundIdx);
                    if (mutedIdx.some(mi => mi > lo && mi < hi)) return;
                }
                const bi = cur.findIndex(f => f !== 'x');
                const rootBass = bi >= 0 && (tuning[bi] + cur[bi]) % 12 === target[0];
                const score = mutePenalty - (rootBass ? 3 : 0) + mx - opens * 0.75;
                out.push({ frets: cur.slice(), base: mn, score });
                return;
            }
            for (const opt of options[si]) { cur[si] = opt; rec(si + 1); cur[si] = 'x'; }
        })(0);
        if (out.length > 600) break;
    }
    out.sort((a, b) => (a.score - b.score) || (a.base - b.base));
    return out.slice(0, 6);
}

function assignFingers(frets) {
    // One finger per fret position, lowest fret = index finger. Strings sharing
    // a fret get the same finger (a small barre) only when every string between
    // them is pressed at that fret or higher — otherwise one finger cannot hold
    // both, and they are given separate fingers.
    const canBarre = (fret, a, b) => {
        for (let k = a + 1; k < b; k++) {
            if (frets[k] === 'x' || frets[k] < fret) return false;
        }
        return true;
    };
    const byFret = {};
    frets.forEach((f, i) => { if (f !== 'x' && f > 0) (byFret[f] = byFret[f] || []).push(i); });
    const fingers = frets.map(f => f === 'x' ? null : (f === 0 ? 0 : null));
    let next = 1;
    for (const fret of Object.keys(byFret).map(Number).sort((a, b) => a - b)) {
        const idxs = byFret[fret];
        let runStart = 0;
        for (let r = 1; r <= idxs.length; r++) {
            if (r === idxs.length || !canBarre(fret, idxs[runStart], idxs[r])) {
                if (next > 4) return null; // more fingers than a hand has
                for (let t = runStart; t < r; t++) fingers[idxs[t]] = next;
                next++;
                runStart = r;
            }
        }
    }
    return fingers;
}

// Diagram window: start at the nut if the shape fits in the first four frets,
// otherwise shift up so the lowest pressed fret is at the top.
function diagramStart(frets) {
    const ft = frets.filter(f => f !== 'x' && f > 0);
    if (!ft.length) return 1;
    if (Math.max(...ft) <= 4) return 1;
    return Math.min(...ft);
}

function chordDiagramSVG(frets, fingers, stringNotes) {
    const nS = frets.length, sw = 26, fh = 30, padL = 30, padT = 34;
    const pressed = frets.filter(f => f !== 'x' && f > 0);
    const start = diagramStart(frets);
    // The window grows beyond four rows when the fingering spans more frets,
    // so every pressed fret stays inside the diagram — no dot is ever dropped.
    const nF = Math.max(4, pressed.length ? Math.max(...pressed) - start + 1 : 4);
    const w = padL + (nS - 1) * sw + 24, h = padT + nF * fh + (stringNotes ? 16 : 10);
    let s = `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">`;
    for (let i = 0; i < nS; i++) {
        const x = padL + i * sw;
        s += `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + nF * fh}" stroke="var(--text-faint)" stroke-width="1.2"/>`;
    }
    for (let j = 0; j <= nF; j++) {
        const y = padT + j * fh;
        // Thick top line = the nut (only when the diagram starts at fret 1);
        // shifted diagrams draw all fret wires thin
        const thick = (j === 0 && start === 1) ? 5 : 1.2;
        s += `<line x1="${padL - 8}" y1="${y}" x2="${padL + (nS - 1) * sw + 8}" y2="${y}" stroke="var(--text-muted)" stroke-width="${thick}"/>`;
    }
    // Fret numbers on the left: the first row when shifted, and every row once
    // the window grew past four frets so the higher positions stay readable
    if (start > 1) {
        for (let j = 0; j < nF; j++) {
            if (j === 0 || nF > 4)
                s += `<text x="${padL - 18}" y="${padT + j * fh + fh * 0.75}" font-size="10" fill="var(--text-faint)" font-family="Arial">${start + j}</text>`;
        }
    }
    for (let i = 0; i < nS; i++) {
        const x = padL + i * sw;
        if (frets[i] === 'x') s += `<text x="${x}" y="${padT - 8}" text-anchor="middle" font-size="13" fill="var(--text-error)" font-family="Arial">×</text>`;
        else if (frets[i] === 0) s += `<circle cx="${x}" cy="${padT - 13}" r="4.5" fill="none" stroke="var(--text-muted)" stroke-width="1.5"/>`;
        else {
            const row = frets[i] - start;
            if (row < 0 || row >= nF) continue; // unreachable: the window always fits
            const y = padT + (row + 0.5) * fh;
            s += `<circle cx="${x}" cy="${y}" r="9" fill="var(--text-normal)"/>`;
            // Note name inside the dot (falls back to the finger number when
            // per-string notes are unavailable)
            const label = (stringNotes && stringNotes[i] != null) ? stringNotes[i] : ((fingers && fingers[i]) ? fingers[i] : '');
            if (label) {
                const fs = String(label).length > 1 ? 8 : 10;
                s += `<text x="${x}" y="${y + (fs === 10 ? 3.5 : 3)}" text-anchor="middle" font-size="${fs}" fill="var(--background-primary)" font-family="Arial">${label}</text>`;
            }
        }
    }
    if (stringNotes) {
        for (let i = 0; i < nS; i++) {
            const x = padL + i * sw;
            s += `<text x="${x}" y="${padT + nF * fh + 11}" text-anchor="middle" font-size="9" fill="var(--text-faint)" font-family="Arial">${stringNotes[i]}</text>`;
        }
    }
    return s + `</svg>`;
}

function identifyChords(sounding) {
    const res = [];
    for (let r = 0; r < 12; r++) {
        for (const type of CHORD_TYPES) {
            const tones = type.intervals.map(i => (r + i) % 12);
            const tSet = new Set(tones);
            let missing = 0, extra = false;
            tSet.forEach(pc => { if (!sounding.has(pc)) missing++; });
            sounding.forEach(pc => { if (!tSet.has(pc)) extra = true; });
            if (extra) continue;
            if (missing === 0) res.push({ root: r, type, exact: true });
            else if (missing === 1 && sounding.size >= 2) res.push({ root: r, type, exact: false });
        }
    }
    res.sort((a, b) => (b.exact - a.exact) || (a.type.intervals.length - b.type.intervals.length));
    return res.slice(0, 8);
}

// Parse custom (non-standard) fingerings from chords.txt
// Format:  instrument | tuning | chord | frets
// Frets: one char per string, LEFT to RIGHT from the 1st (highest) string.
// 0-9 = fret, a/b/c = fret 10/11/12, x = muted.
function parseCustomChords(txt) {
    const out = [];
    if (!txt) return out;
    const flatMap = { 'Db': 'C#', 'Eb': 'D#', 'Gb': 'F#', 'Ab': 'G#', 'Bb': 'A#' };
    const fretLut = { a: 10, b: 11, c: 12, d: 13, e: 14 };
    for (const raw of txt.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const parts = line.split('|').map(s => s.trim());
        if (parts.length < 4) continue;
        const inst = parts[0].toLowerCase();
        if (inst !== 'ukulele' && inst !== 'guitar') continue;
        const tunIdx = TUNINGS[inst].findIndex(t => t.name.toLowerCase() === parts[1].toLowerCase());
        if (tunIdx < 0) continue;
        const nameMatch = parts[2].match(/^([A-G][#b]?)(.*)$/);
        if (!nameMatch) continue;
        let rootName = nameMatch[1];
        const suffix = nameMatch[2].trim();
        if (flatMap[rootName]) rootName = flatMap[rootName];
        const root = NOTES.indexOf(rootName);
        if (root < 0) continue;
        const type = CHORD_TYPES.find(t => t.suffix === suffix);
        if (!type) continue;
        const chars = parts[3].replace(/[\s,]/g, '').split('').reverse();
        const n = TUNINGS[inst][tunIdx].pcs.length;
        if (chars.length !== n) continue;
        const frets = chars.map(ch => {
            if (ch === 'x' || ch === 'X') return 'x';
            if (/[0-9]/.test(ch)) return +ch;
            const f = fretLut[ch.toLowerCase()];
            return (f === undefined) ? null : f;
        });
        if (frets.some(f => f === null)) continue;
        out.push({ instrument: inst, tuningIdx: tunIdx, root, type, frets });
    }
    return out;
}

/* ==================== SHARED STYLES ==================== */
function injectStyles() {
    // Replace any previously injected style block so CSS updates take effect
    // after a plugin reload without restarting the whole app
    const stale = document.getElementById('mc-styles');
    if (stale) stale.remove();
    const st = document.createElement('style');
    st.id = 'mc-styles';
    st.textContent = `
        .mc-view { padding: 14px; }
        .mc-title { font-size: 1.15em; font-weight: 700; margin: 0 0 12px; color: var(--text-normal); display: flex; align-items: center; gap: 8px; }
        .mc-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 10px; }
        .mc-select { background: var(--background-primary); color: var(--text-normal); border: 1px solid var(--background-modifier-border); border-radius: 8px; padding: 3px 8px; font-size: 13px; }
        .mc-seg { display: inline-flex; border: 1px solid var(--background-modifier-border); border-radius: 10px; overflow: hidden; margin-bottom: 14px; }
        .mc-seg button { border: none; background: transparent; padding: 5px 18px; cursor: pointer; color: var(--text-muted); font-size: 13px; }
        .mc-seg button:hover { background: var(--background-modifier-hover); }
        .mc-seg button.mc-active { background: var(--interactive-accent); color: var(--text-on-accent); font-weight: 600; }
        .mc-chip { border: 1px solid var(--background-modifier-border); background: transparent; color: var(--text-normal); border-radius: 999px; padding: 3px 12px; font-size: 12px; cursor: pointer; transition: background .12s; }
        .mc-chip:hover { background: var(--background-modifier-hover); }
        .mc-chip.mc-active { background: var(--interactive-accent); border-color: var(--interactive-accent); color: var(--text-on-accent); font-weight: 600; }
        .mc-label { color: var(--text-muted); font-size: 0.88em; margin-right: 2px; }
        .mc-hint { color: var(--text-faint); margin-bottom: 8px; font-size: 0.88em; }
        .mc-name { font-size: 1.35em; font-weight: 700; margin-right: 8px; }
        .mc-note-pill { display: inline-block; padding: 1px 9px; margin-right: 4px; border-radius: 999px; background: var(--background-modifier-hover); font-size: 0.82em; color: var(--text-muted); }
        .mc-note-pill.mc-sel-on { background: var(--interactive-accent); color: var(--text-on-accent); font-weight: 600; }
        .mc-card { text-align: center; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 14px; padding: 10px 10px 6px; transition: box-shadow .15s, transform .15s; }
        .mc-card:hover { box-shadow: 0 4px 16px rgba(0,0,0,.14); transform: translateY(-2px); }
        .mc-card-name { font-weight: 700; margin-bottom: 4px; font-size: 1.05em; color: var(--text-normal); }
        .mc-badge { color: var(--text-accent); font-weight: 500; font-size: 0.72em; letter-spacing: .04em; }
        .mc-fret-label { color: var(--text-muted); font-weight: normal; font-size: 0.82em; }
        .mc-result { padding: 8px 12px; margin-bottom: 6px; background: var(--background-primary); border: 1px solid var(--background-modifier-border); border-radius: 10px; display: flex; align-items: baseline; gap: 10px; }
        .mc-result b { font-size: 1.18em; }
        .mc-result b.mc-exact { color: var(--text-accent); }
        .mc-result span { color: var(--text-muted); }
        .mc-cell { width: 24px; height: 24px; line-height: 22px; text-align: center; cursor: pointer; border-radius: 8px; font-size: 11px; border: 1px solid var(--background-modifier-border); color: var(--text-muted); transition: border-color .12s, background .12s, transform .06s; }
        .mc-cell:hover { border-color: var(--interactive-accent); color: var(--text-normal); }
        .mc-cell:active { transform: scale(.9); }
        .mc-cell.mc-on { background: var(--interactive-accent); border-color: var(--interactive-accent); color: var(--text-on-accent); font-weight: 700; }
        .mc-cell.mc-head { border: none; cursor: default; height: 16px; line-height: 16px; font-size: 10px; color: var(--text-faint); }
        .mc-cell.mc-head:hover { color: var(--text-faint); }
        .mc-cell.mc-toggle { border-style: dashed; }
        .mc-cell.mc-toggle.mc-on { background: var(--text-error); border-color: var(--text-error); }
        .mc-cell.mc-toggle.mc-open { border-style: solid; border-width: 1.5px; border-color: var(--interactive-accent); color: var(--text-normal); font-weight: 600; }
        .mc-strlbl { width: 36px; text-align: center; font-size: 10px; color: var(--text-muted); flex: 0 0 36px; }
        .mc-group { color: var(--text-faint); font-size: 0.75em; text-transform: uppercase; letter-spacing: .07em; margin: 10px 0 4px; }
        .mc-sector { cursor: pointer; transition: filter .15s, fill .25s; }
        .mc-sector:hover { filter: saturate(1.25) brightness(1.04); }
    `;
    document.head.appendChild(st);
}

/* ==================== SETTINGS TAB ==================== */
class MusicSettingTab extends PluginSettingTab {
    constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl('h2', { text: "Musician's Companion" });

        new Setting(containerEl)
            .setName('Default instrument')
            .setDesc('Instrument used in the Reference and Identifier.')
            .addDropdown(dd => dd
                .addOption('ukulele', 'Ukulele')
                .addOption('guitar', 'Guitar')
                .setValue(this.plugin.settings.instrument)
                .onChange(async v => {
                    this.plugin.settings.instrument = v;
                    await this.plugin.saveSettings();
                    this.plugin.refreshViews();
                    this.display();
                }));

        const inst = this.plugin.settings.instrument;
        new Setting(containerEl)
            .setName('Default tuning')
            .setDesc('Tuning used in the Reference and Identifier.')
            .addDropdown(dd => {
                TUNINGS[inst].forEach((t, i) => dd.addOption(String(i), t.name));
                dd.setValue(String(this.plugin.settings.tunings[inst] || 0));
                dd.onChange(async v => {
                    this.plugin.settings.tunings[inst] = +v;
                    await this.plugin.saveSettings();
                    this.plugin.refreshViews();
                });
            });

        containerEl.createEl('h3', { text: 'Fingering filters' });
        const f = this.plugin.settings.filters;
        const save = async () => { await this.plugin.saveSettings(); this.plugin.refreshViews(); };

        new Setting(containerEl)
            .setName('No muted strings at all')
            .setDesc('Exclude fingerings where any string is muted.')
            .addToggle(t => t.setValue(f.noMutes).onChange(async v => { f.noMutes = v; await save(); }));

        new Setting(containerEl)
            .setName('No muted strings in the middle')
            .setDesc('Exclude fingerings where a muted string sits between played strings.')
            .addToggle(t => t.setValue(f.noInteriorMutes).onChange(async v => { f.noInteriorMutes = v; await save(); }));

        new Setting(containerEl)
            .setName('Maximum fret span')
            .setDesc('How many frets the pressed strings may span.')
            .addDropdown(dd => {
                for (let i = 1; i <= 7; i++) dd.addOption(String(i), String(i));
                dd.setValue(String(f.maxSpan));
                dd.onChange(async v => { f.maxSpan = +v; await save(); });
            });

        new Setting(containerEl)
            .setName('Minimum sounding strings')
            .setDesc('Auto = all but one string must sound.')
            .addDropdown(dd => {
                dd.addOption('0', 'Auto');
                for (let i = 2; i <= 6; i++) dd.addOption(String(i), String(i));
                dd.setValue(String(f.minSounding || 0));
                dd.onChange(async v => { f.minSounding = +v; await save(); });
            });

        new Setting(containerEl)
            .setName('Highest allowed fret')
            .setDesc('Fingerings using frets above this are excluded.')
            .addDropdown(dd => {
                for (let i = 5; i <= 15; i++) dd.addOption(String(i), String(i));
                dd.setValue(String(f.maxFret));
                dd.onChange(async v => { f.maxFret = +v; await save(); });
            });
    }
}

/* ==================== CIRCLE OF FIFTHS ==================== */
const MINORS = { 'C':'Am','G':'Em','D':'Bm','A':'F#m','E':'C#m','B':'G#m','F#':'Ebm','C#':'Bbm','G#':'Fm','D#':'Cm','A#':'Gm','F':'Dm' };
const MAJOR_DATA = {
    'C':  { I:'C',  ii:'Dm',  iii:'Em',  IV:'F',  V:'G',  vi:'Am',  vii:'B'  },
    'G':  { I:'G',  ii:'Am',  iii:'Bm',  IV:'C',  V:'D',  vi:'Em',  vii:'F#' },
    'D':  { I:'D',  ii:'Em',  iii:'F#m', IV:'G',  V:'A',  vi:'Bm',  vii:'C#' },
    'A':  { I:'A',  ii:'Bm',  iii:'C#m', IV:'D',  V:'E',  vi:'F#m', vii:'G#' },
    'E':  { I:'E',  ii:'F#m', iii:'G#m', IV:'A',  V:'B',  vi:'C#m', vii:'D#' },
    'B':  { I:'B',  ii:'C#m', iii:'Ebm', IV:'E',  V:'F#', vi:'G#m', vii:'A#' },
    'F#': { I:'F#', ii:'G#m', iii:'Bbm', IV:'B',  V:'C#', vi:'Ebm', vii:'F'  },
    'C#': { I:'C#', ii:'Ebm', iii:'Fm',  IV:'F#', V:'G#', vi:'Bbm', vii:'C'  },
    'G#': { I:'G#', ii:'Bbm', iii:'Cm',  IV:'C#', V:'D#', vi:'Fm',  vii:'G'  },
    'D#': { I:'D#', ii:'Fm',  iii:'Gm',  IV:'G#', V:'A#', vi:'Cm',  vii:'D'  },
    'A#': { I:'A#', ii:'Cm',  iii:'Dm',  IV:'D#', V:'F',  vi:'Gm',  vii:'A'  },
    'F':  { I:'F',  ii:'Gm',  iii:'Am',  IV:'A#', V:'C',  vi:'Dm',  vii:'E'  },
};
// Diatonic chords of the natural minor scale, generated from the scale
// degrees (i: 0, ii°: 2, III: 3, iv: 5, v: 7, VI: 8, VII: 10) and written
// with the names that exist on the circle — sharps on the sharp side, flats
// on the flat side. Diminished and major chords (ii°, III, VI, VII) sit on
// major sectors, like 'B' in Am.
const MINOR_DATA = {
    'C':  { i:'Am',  'ii°':'B',   III:'C',   iv:'Dm',  v:'Em',  VI:'F',  VII:'G'   },
    'G':  { i:'Em',  'ii°':'F#',  III:'G',   iv:'Am',  v:'Bm',  VI:'C',  VII:'D'   },
    'D':  { i:'Bm',  'ii°':'C#',  III:'D',   iv:'Em',  v:'F#m', VI:'G',  VII:'A'   },
    'A':  { i:'F#m', 'ii°':'G#',  III:'A',   iv:'Bm',  v:'C#m', VI:'D',  VII:'E'   },
    'E':  { i:'C#m', 'ii°':'D#',  III:'E',   iv:'F#m', v:'G#m', VI:'A',  VII:'B'   },
    'B':  { i:'G#m', 'ii°':'A#',  III:'B',   iv:'C#m', v:'Ebm', VI:'E',  VII:'F#'  },
    'F#': { i:'Ebm', 'ii°':'F',   III:'F#',  iv:'G#m', v:'Bbm', VI:'B',  VII:'C#'  },
    'C#': { i:'Bbm', 'ii°':'C',   III:'C#',  iv:'Ebm', v:'Fm',  VI:'F#', VII:'G#'  },
    'G#': { i:'Fm',  'ii°':'G',   III:'G#',  iv:'Bbm', v:'Cm',  VI:'C#', VII:'D#'  },
    'D#': { i:'Cm',  'ii°':'D',   III:'D#',  iv:'Fm',  v:'Gm',  VI:'G#', VII:'A#'  },
    'A#': { i:'Gm',  'ii°':'A',   III:'A#',  iv:'Cm',  v:'Dm',  VI:'D#', VII:'F'   },
    'F':  { i:'Dm',  'ii°':'E',   III:'F',   iv:'Gm',  v:'Am',  VI:'A#', VII:'C'   },
};
const MINOR_TO_MAJOR = { 'Am':'C','Em':'G','Bm':'D','F#m':'A','C#m':'E','G#m':'B','Ebm':'F#','Bbm':'C#','Fm':'G#','Cm':'D#','Gm':'A#','Dm':'F' };
const ALTS = { 'B':'Cb','F#':'Gb','C#':'Db','G#':'Ab','D#':'Eb','A#':'Bb' };
const NOTES_ORDER = ['C','G','D','A','E','B','F#','C#','G#','D#','A#','F'];
const SLICE = 360 / 12;

// Renders the interactive circle into any container (used inside the combined view)
function renderCircleOfFifths(container) {
    const isDark = document.body.classList.contains('theme-dark');
    const majorFill = {}, minorFill = {};

    const size = 480, center = size / 2;
    const R = 178, M = 112, IN = 52;
    const svg = container.createEl('div');
    let s = `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">`;

    NOTES_ORDER.forEach((note, i) => {
        majorFill[note] = 'var(--background-primary)';
        minorFill[MINORS[note]] = 'var(--background-secondary)';

        const a1 = (i * SLICE - 90) * Math.PI / 180;
        const a2 = ((i + 1) * SLICE - 90) * Math.PI / 180;
        const P = (r, a) => [center + r * Math.cos(a), center + r * Math.sin(a)];
        const [ox1, oy1] = P(R, a1),  [ox2, oy2] = P(R, a2);
        const [mx1, my1] = P(M, a1),  [mx2, my2] = P(M, a2);
        const [ix1, iy1] = P(IN, a1), [ix2, iy2] = P(IN, a2);

        s += `<path id="mc-sector-${note}" class="mc-sector" d="M ${ox1},${oy1} A ${R},${R} 0 0 1 ${ox2},${oy2} L ${mx2},${my2} A ${M},${M} 0 0 0 ${mx1},${my1} Z"
               fill="${majorFill[note]}" stroke="var(--text-faint)" stroke-width="1"
               onclick="window.selectNote('${note}')"/>`;
        const minor = MINORS[note];
        s += `<path id="mc-minor-${minor}" class="mc-sector" d="M ${mx1},${my1} A ${M},${M} 0 0 1 ${mx2},${my2} L ${ix2},${iy2} A ${IN},${IN} 0 0 0 ${ix1},${iy1} Z"
               fill="${minorFill[minor]}" stroke="var(--text-faint)" stroke-width="1"
               onclick="window.selectMinor('${minor}')"/>`;

        const mid = (i * SLICE + SLICE / 2 - 90) * Math.PI / 180;
        const tx = center + 147 * Math.cos(mid), ty = center + 147 * Math.sin(mid);
        s += `<text x="${tx}" y="${ty + 6}" text-anchor="middle" font-size="19" font-weight="bold" font-family="Arial" fill="var(--text-normal)" pointer-events="none">${note}</text>`;
        const pmx = center + 78 * Math.cos(mid), pmy = center + 78 * Math.sin(mid);
        s += `<text x="${pmx}" y="${pmy + 5}" text-anchor="middle" font-size="12.5" font-family="Arial" fill="var(--text-normal)" pointer-events="none">${minor}</text>`;

        const alt = ALTS[note];
        if (alt) {
            const ax = center + (R + 14) * Math.cos(mid), ay = center + (R + 14) * Math.sin(mid);
            s += `<text x="${ax}" y="${ay + 4}" text-anchor="middle" font-size="11" font-family="Arial" fill="var(--text-faint)" pointer-events="none">${alt}</text>`;
        }
    });

    s += `<circle cx="${center}" cy="${center}" r="${R}"  fill="none" stroke="var(--text-faint)" stroke-width="1.5" pointer-events="none"/>`;
    s += `<circle cx="${center}" cy="${center}" r="${M}"  fill="none" stroke="var(--text-faint)" stroke-width="1" pointer-events="none"/>`;
    s += `<circle cx="${center}" cy="${center}" r="${IN}" fill="var(--background-primary)" stroke="var(--text-faint)" stroke-width="1.5" pointer-events="none"/>`;
    s += `<text id="mc-center-key" x="${center}" y="${center + 2}" text-anchor="middle" font-size="30" font-weight="bold" font-family="Arial" fill="var(--text-normal)" pointer-events="none">?</text>`;
    s += `<text id="mc-center-sub" x="${center}" y="${center + 22}" text-anchor="middle" font-size="11" font-family="Arial" fill="var(--text-muted)" pointer-events="none">pick a key</text>`;
    s += `<g id="mc-outline-layer" pointer-events="none"></g>`;
    s += `<g id="mc-degree-layer" pointer-events="none"></g>`;
    s += `</svg>`;
    svg.innerHTML = s;

    container.createEl('div', { cls: 'mc-hint', text: 'Click a sector to select a key — outer ring for major, inner ring for minor.' });

    window.selectNote = (note) => window.doSelect(note, note, MAJOR_DATA);
    window.selectMinor = (minor) => {
        const pos = MINOR_TO_MAJOR[minor];
        if (pos) window.doSelect(pos, minor, MINOR_DATA);
    };
    window.doSelect = (pos, primary, DATA) => {
        const data = DATA[pos];
        if (!data) return;
        const outlineLayer = document.getElementById('mc-outline-layer');
        const degLayer = document.getElementById('mc-degree-layer');
        const isMinorKey = DATA === MINOR_DATA;

        NOTES_ORDER.forEach(n => {
            ['mc-sector-' + n, 'mc-minor-' + MINORS[n]].forEach(id => {
                const el = document.getElementById(id);
                if (el) {
                    el.setAttribute('fill', id.startsWith('mc-sector') ? majorFill[n] : minorFill[MINORS[n]]);
                    el.setAttribute('stroke', 'var(--text-faint)');
                    el.setAttribute('stroke-width', '1');
                    el.style.filter = '';
                }
            });
        });
        outlineLayer.innerHTML = '';
        degLayer.innerHTML = '';

        const labelMap = {};
        for (const [label, sec] of Object.entries(data)) {
            if (!sec) continue;
            const text = label === 'vii' ? 'vii°' : label;
            if (!labelMap[sec]) labelMap[sec] = [];
            labelMap[sec].push(text);
        }

        for (const [sec, labels] of Object.entries(labelMap)) {
            const isMinor = sec.toLowerCase().endsWith('m');
            const el = document.getElementById((isMinor ? 'mc-minor-' : 'mc-sector-') + sec);
            if (!el) continue;
            const isPrimary = sec === primary;
            const isTonic = labels.includes('I') || labels.includes('i');

            if (isTonic) {
                // Light blue fill for the tonic, light outline for the clicked sector
                el.setAttribute('fill', '#a8d4ff');
                el.setAttribute('stroke', isDark ? '#e6eef5' : '#3a3a3a');
                el.setAttribute('stroke-width', '3.5');
            } else {
                el.setAttribute('fill', isDark ? '#454f5e' : '#e6e6e6');
                el.setAttribute('stroke', 'var(--text-faint)');
                el.setAttribute('stroke-width', '2');
            }

            let idx = NOTES_ORDER.indexOf(sec);
            if (idx < 0) idx = NOTES_ORDER.findIndex(m => MINORS[m] === sec);
            if (idx < 0) continue;
            const a = (idx * SLICE + SLICE / 2 - 90) * Math.PI / 180;
            const r = isMinor ? M - 15 : M + 15;
            const x = center + r * Math.cos(a), y = center + r * Math.sin(a) + 4;
            const color = isTonic ? '#0b62c4' : 'var(--text-muted)';
            degLayer.innerHTML += `<text x="${x}" y="${y}" text-anchor="middle" font-size="12" font-weight="bold" font-family="Arial" fill="${color}">${labels.join('·')}</text>`;
        }

        const ck = document.getElementById('mc-center-key');
        const cs = document.getElementById('mc-center-sub');
        if (ck) ck.textContent = isMinorKey ? MINORS[pos] : pos;
        if (cs) cs.textContent = isMinorKey ? 'minor · ' + pos : 'major · ' + MINORS[pos];
    };
}

/* ==================== COMBINED VIEW ==================== */
class ChordView extends ItemView {
    constructor(leaf, plugin) {
        super(leaf);
        this.plugin = plugin;
        this.mode = 'ref';
        this.root = 0;
        this.typeIdx = 0;
        this.pressed = [];
        this.muted = [];
        this.applySettings();
    }

    // Re-read instrument/tuning from settings (on open and when settings change)
    applySettings() {
        const st = this.plugin.settings;
        this.instrument = TUNINGS[st.instrument] ? st.instrument : 'ukulele';
        this.tuningIdx = this.clampTuningIdx(st.tunings[this.instrument] || 0);
        if (this.body) this.renderBody();
    }
    getDisplayText() { return "Musician's Companion"; }
    getViewType() { return 'chord-companion-view'; }
    get tuning() { return TUNINGS[this.instrument][this.tuningIdx]; }

    clampTuningIdx(i) {
        return Math.max(0, Math.min(i, TUNINGS[this.instrument].length - 1));
    }

    setMode(m) {
        this.mode = m;
        if (this.body) this.renderBody();
    }

    async onOpen() {
        injectStyles();
        await this.plugin.reloadCustomChords();

        const c = this.containerEl.children[1] || this.containerEl;
        c.empty();
        c.addClass('mc-view');

        c.createEl('div', { cls: 'mc-title', text: "Musician's Companion" });

        const seg = c.createDiv({ cls: 'mc-seg' });
        this.refBtn = seg.createEl('button', { text: 'Reference' });
        this.idBtn = seg.createEl('button', { text: 'Identifier' });
        this.circleBtn = seg.createEl('button', { text: 'Circle' });
        this.circleBtn.onclick = () => { this.mode = 'circle'; this.renderBody(); };
        this.refBtn.onclick = () => { this.mode = 'ref'; this.renderBody(); };
        this.idBtn.onclick = () => { this.mode = 'id'; this.renderBody(); };

        this.body = c.createDiv();
        this.renderBody();
    }

    renderBody() {
        this.circleBtn.classList.toggle('mc-active', this.mode === 'circle');
        this.refBtn.classList.toggle('mc-active', this.mode === 'ref');
        this.idBtn.classList.toggle('mc-active', this.mode === 'id');
        if (this.mode === 'circle') this.renderCircle();
        else if (this.mode === 'id') this.renderId();
        else this.renderRef();
    }

    renderCircle() {
        this.body.empty();
        this.body.style.textAlign = 'center';
        renderCircleOfFifths(this.body);
    }

    renderRef() {
        const body = this.body;
        body.empty();
        body.style.textAlign = 'left';



        const noteRow = body.createDiv({ cls: 'mc-row' });
        noteRow.createSpan({ text: 'Note:', cls: 'mc-label' });
        NOTES.forEach((n, i) => {
            const b = noteRow.createEl('button', { text: n });
            b.className = 'mc-chip' + (i === this.root ? ' mc-active' : '');
            b.onclick = () => { this.root = i; this.renderRef(); };
        });

        const typeRow = body.createDiv({ cls: 'mc-row' });
        typeRow.createSpan({ text: 'Type:', cls: 'mc-label' });
        CHORD_TYPES.forEach((t, i) => {
            const b = typeRow.createEl('button', { text: t.label });
            b.className = 'mc-chip' + (i === this.typeIdx ? ' mc-active' : '');
            b.onclick = () => { this.typeIdx = i; this.renderRef(); };
        });

        this.refResults = body.createDiv();
        this.renderRefResults();
    }

    renderRefResults() {
        const type = CHORD_TYPES[this.typeIdx];
        const pcs = chordPcs(this.root, type);
        const name = NOTES[this.root] + type.suffix;
        // Actual sounding note per string for a given fingering ('×' = muted)
        const notesFor = (frets) => frets.map((f, i) => f === 'x' ? '×' : NOTES[(this.tuning.pcs[i] + f) % 12]);
        this.refResults.empty();
        const head = this.refResults.createDiv();
        head.style.cssText = 'margin-bottom:12px;';
        head.innerHTML = `<span class="mc-name">${name}</span>`
            + pcs.map(p => `<span class="mc-note-pill">${NOTES[p]}</span>`).join('');

        const wrap = this.refResults.createDiv();
        wrap.style.cssText = 'display:flex; flex-wrap:wrap; gap:14px; align-items:flex-start;';

        // Custom (non-standard) fingerings from chords.txt first
        const custom = (this.plugin.customChords || []).filter(c =>
            c.instrument === this.instrument && c.tuningIdx === this.tuningIdx &&
            c.root === this.root && c.type === type);
        const customKeys = new Set();
        custom.forEach(cu => {
            customKeys.add(cu.frets.join(','));
            const fingers = assignFingers(cu.frets);
            const start = diagramStart(cu.frets);
            const card = wrap.createDiv({ cls: 'mc-card' });
            card.innerHTML = `<div class="mc-card-name">${name}${start > 1 ? ` <span class="mc-fret-label">· fret ${start}</span>` : ''}</div>`
                + chordDiagramSVG(cu.frets, fingers, notesFor(cu.frets));
        });

        const voicings = generateVoicings(this.tuning.pcs, pcs, this.plugin.settings.filters)
            .filter(v => !customKeys.has(v.frets.join(',')));
        if (!custom.length && !voicings.length) {
            this.refResults.createDiv({ text: 'No fingerings found (chord too dense for this instrument).', cls: 'mc-hint' });
            return;
        }
        voicings.forEach(v => {
            const start = diagramStart(v.frets);
            const fingers = assignFingers(v.frets);
            const card = wrap.createDiv({ cls: 'mc-card' });
            card.innerHTML = `<div class="mc-card-name">${name}${start > 1 ? ` <span class="mc-fret-label">· fret ${start}</span>` : ''}</div>`
                + chordDiagramSVG(v.frets, fingers, notesFor(v.frets));
        });
    }

    renderId() {
        const body = this.body;
        body.empty();
        body.style.textAlign = 'left';
        const n = this.tuning.pcs.length;
        this.pressed = new Array(n).fill(null);
        this.muted = new Array(n).fill(false);



        body.createDiv({
            text: 'Rows are numbered like tablature: 1 = thinnest string. Click a fret to press the string, click again to release. Column 0 toggles open / muted; the accent outline marks a sounding open string. Unmatched chords are retried without open strings.',
            cls: 'mc-hint'
        });

        const gridOuter = body.createDiv({ cls: 'mc-card' });
        gridOuter.style.cssText = 'padding:12px; overflow-x:auto; display:inline-block; max-width:100%;';
        this.gridWrap = gridOuter.createDiv();

        this.idResult = body.createDiv();
        this.idResult.style.marginTop = '12px';

        window.mcPress = (si, f) => {
            this.muted[si] = false; // pressing a fret always un-mutes the string
            this.pressed[si] = this.pressed[si] === f ? null : f;
            this.renderIdGrid();
            this.updateIdentify();
        };
        window.mcToggle = (si) => {
            this.muted[si] = !this.muted[si];
            if (this.muted[si]) this.pressed[si] = null;
            this.renderIdGrid();
            this.updateIdentify();
        };

        this.renderIdGrid();
        this.updateIdentify();
    }

    renderIdGrid() {
        const wrap = this.gridWrap;
        wrap.empty();
        const n = this.tuning.pcs.length;

        // header row
        const head = wrap.createDiv();
        head.style.cssText = 'display:flex; gap:3px; margin-bottom:6px; align-items:center;';
        const h0 = head.createSpan({ text: 'str', cls: 'mc-strlbl' });
        h0.style.fontWeight = '600';
        head.createSpan({ text: '0', cls: 'mc-cell mc-head' });
        for (let f = 1; f <= 12; f++) {
            head.createSpan({ text: String(f), cls: 'mc-cell mc-head' });
        }

        // rows top to bottom: string 1 (thinnest) first — like tablature
        for (let si = n - 1; si >= 0; si--) {
            const strNum = n - si;
            const row = wrap.createDiv();
            row.style.cssText = 'display:flex; gap:3px; margin-bottom:4px; align-items:center;';

            row.createSpan({ text: String(strNum), cls: 'mc-strlbl' });

            // The 0-column toggle: '×' when muted, the open note otherwise —
            // outlined with the accent color while the string actually sounds open
            const isOpen = !this.muted[si] && !this.pressed[si];
            const tgl = row.createSpan({ text: this.muted[si] ? '×' : NOTES[this.tuning.pcs[si]] });
            tgl.className = 'mc-cell mc-toggle' + (this.muted[si] ? ' mc-on' : (isOpen ? ' mc-open' : ''));
            tgl.onclick = () => window.mcToggle(si);

            for (let f = 1; f <= 12; f++) {
                const on = this.pressed[si] === f;
                // Pressed cells show the sounding note instead of the fret number
                // (the column position still tells the fret, as in the header)
                const cell = row.createSpan({ text: on ? NOTES[(this.tuning.pcs[si] + f) % 12] : '' });
                cell.className = 'mc-cell' + (on ? ' mc-on' : '');
                cell.onclick = () => window.mcPress(si, f);
            }
        }
    }

    updateIdentify() {
        const n = this.tuning.pcs.length;
        const sounding = new Set(), pressedSet = new Set();
        this.tuning.pcs.forEach((pc, si) => {
            if (this.muted[si]) return;
            const pcSounding = (pc + (this.pressed[si] || 0)) % 12;
            sounding.add(pcSounding);
            if (this.pressed[si]) pressedSet.add(pcSounding);
        });

        const res = this.idResult;
        res.empty();

        // Selection bar: state of every string, 1st (thinnest) first
        const selBar = res.createDiv({ cls: 'mc-row' });
        selBar.style.cssText = 'margin-bottom:8px;';
        selBar.createSpan({ text: 'Selected:', cls: 'mc-label' });
        for (let si = n - 1; si >= 0; si--) {
            const strNum = n - si;
            const pill = selBar.createSpan({ cls: 'mc-note-pill' });
            if (this.muted[si]) {
                pill.textContent = strNum + '·×';
                pill.style.textDecoration = 'line-through';
            } else if (this.pressed[si]) {
                pill.textContent = strNum + '·' + NOTES[(this.tuning.pcs[si] + this.pressed[si]) % 12];
                pill.classList.add('mc-sel-on');
            } else {
                pill.textContent = strNum + '·' + NOTES[this.tuning.pcs[si]];
            }
        }

        if (sounding.size === 0) {
            res.createDiv({ text: 'All strings are muted.', cls: 'mc-hint' });
            return;
        }
        if (sounding.size === 1) {
            const noteName = NOTES[[...sounding][0]];
            res.createDiv({ text: `Single note: ${noteName}. Press more strings to identify a chord.`, cls: 'mc-hint' });
            return;
        }

        let matches = identifyChords(sounding);
        let noteText = 'Sounding notes: ' + [...sounding].map(pc => NOTES[pc]).join(' ');
        if (!matches.length && pressedSet.size >= 2) {
            matches = identifyChords(pressedSet);
            if (matches.length) noteText = 'Open strings ignored. Pressed notes: ' + [...pressedSet].map(pc => NOTES[pc]).join(' ');
        }

        res.createDiv({ text: noteText, cls: 'mc-hint' });

        if (!matches.length) {
            res.createDiv({ text: 'No matching chord found.' });
            return;
        }
        const exact = matches.filter(m => m.exact);
        const partial = matches.filter(m => !m.exact);
        const renderRow = (m) => {
            const tones = m.type.intervals.map(i => (m.root + i) % 12);
            const div = res.createDiv({ cls: 'mc-result' });
            div.innerHTML = `<b class="${m.exact ? 'mc-exact' : ''}">${NOTES[m.root]}${m.type.suffix}</b>`
                + `<span>notes: ${tones.map(pc => NOTES[pc]).join(' ')}${m.exact ? '' : ' <i>(partial)</i>'}</span>`;
        };
        if (exact.length) {
            res.createDiv({ text: 'Exact matches', cls: 'mc-group' });
            exact.forEach(renderRow);
        }
        if (partial.length) {
            res.createDiv({ text: 'Partial matches', cls: 'mc-group' });
            partial.forEach(renderRow);
        }
    }
}

/* ==================== PLUGIN ==================== */
module.exports = class MusicCompanionPlugin extends Plugin {
    async onload() {
        this.settings = Object.assign(
            { instrument: 'ukulele', tunings: { ukulele: 0, guitar: 0 } },
            await this.loadData()
        );
        this.settings.filters = Object.assign(
            { noMutes: false, noInteriorMutes: false, maxSpan: 3, minSounding: 0, maxFret: 14 },
            this.settings.filters || {}
        );
        this.customChords = [];

        this.registerView('chord-companion-view', (leaf) => new ChordView(leaf, this));
        this.addSettingTab(new MusicSettingTab(this.app, this));

        this.addCommand({
            id: 'open-circle',
            name: 'Open circle of fifths',
            callback: () => this.activateView('circle')
        });
        this.addCommand({
            id: 'open-chords',
            name: 'Open chord reference',
            callback: () => this.activateView('ref')
        });

        this.addRibbonIcon('music', "Open Musician's Companion", () => this.activateView());

        // Close legacy leaves of the old separate circle view, if any remain
        this.app.workspace.onLayoutReady(() => {
            this.app.workspace.getLeavesOfType('music-circle-view').forEach(l => l.detach());
        });
    }

    async reloadCustomChords() {
        this.customChords = [];
        try {
            const txt = await this.app.vault.adapter.read('.obsidian/plugins/music-companion/chords.txt');
            this.customChords = parseCustomChords(txt);
        } catch (e) { /* no chords.txt — computed fingerings only */ }
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }

    // Apply new settings to all open Musician's Companion tabs
    refreshViews() {
        this.app.workspace.getLeavesOfType('chord-companion-view').forEach(l => {
            const v = l.view;
            if (v && typeof v.applySettings === 'function') v.applySettings();
        });
    }

    activateView(mode) {
        const { workspace } = this.app;
        let leaf = workspace.getLeavesOfType('chord-companion-view')[0];
        if (!leaf) {
            leaf = workspace.getLeaf('tab');
            leaf.setViewState({ type: 'chord-companion-view', active: true });
        }
        const view = leaf.view;
        if (mode && view && typeof view.setMode === 'function') view.setMode(mode);
        workspace.revealLeaf(leaf);
    }
};
