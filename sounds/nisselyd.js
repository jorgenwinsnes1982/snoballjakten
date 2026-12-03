/* The game's recorded sounds, made once with ElevenLabs (tools/sounds/make_preview.py): the ride itself and Santa's visit.
   The old built-in sound stays switched off. The game never talks to ElevenLabs. */
(function () {
  'use strict';
  const FILES = ['tell', 'kjor', 'gave', 'nissegave', 'motor', 'dombjeller', 'meier', 'hover', 'prust', 'hoho', 'pakke', 'vind', 'fart', 'sving', 'krasj', 'au', 'hopp', 'landing', 'boost', 'skrens', 'kast', 'treff', 'port', 'bom'];
  // how loud each one should be (level in dB while it sounds), so that quiet and loud files come out balanced
  const LEVEL = { dombjeller: -25, meier: -30, hover: -26, prust: -24, hoho: -17, pakke: -19,
    vind: -23, fart: -25, sving: -23, krasj: -14, au: -20, hopp: -21, landing: -19, boost: -17, skrens: -18, kast: -23, treff: -19, port: -23, bom: -20,
    tell: -18, kjor: -15, gave: -17, nissegave: -14, motor: -19 };
  // the grown-ups' own voices. The children have none (only the shared 'au')
  const VOICED = ['jonas', 'mamma'], CRIES = { latter: -19, woho: -18, jippi: -17, au: -18 };
  for (const w of VOICED) for (const k in CRIES) { FILES.push('stemme_' + w + '_' + k); LEVEL['stemme_' + w + '_' + k] = CRIES[k]; }
  let hero = null, cryAt = -1e9;
  const LOOPS = ['dombjeller', 'meier', 'hover'], DRIVE = ['vind', 'fart', 'sving'];
  let engine = null, heavy = null, giftRun = 0, giftAt = -1e9;
  // what the game's sound calls play: [file, volume, delay in seconds]. Calls that are not here stay silent.
  const EVENTS = { crash: [['krasj', 1], ['au', .9, .16]], flump: [['krasj', .7]], avalanche: [['krasj', .85]], hit: [['treff', 1]], smash: [['treff', .9]], throw: [['kast', 1]],
    jump: [['hopp', 1]], land: [['landing', .9]], boost: [['boost', 1]], skrens: [['skrens', 1]], port: [['port', .9]], pickup: [['port', .45, 0, 1.3]], bom: [['bom', 1]], tell: [['tell', 1]], kjor: [['kjor', 1]], gave: [['gave', 1]],
    nissegave: [['nissegave', 1], ['pakke', .8, .1]],
    // the calls that used to stay silent, made from the same recordings so every course sounds the same
    wave: [['port', 1], ['gave', .6, .1, 1.26]], bell: [['pakke', .75]], slip: [['skrens', .45, 0, 1.45]], reindeer: [['prust', .9]], whistle: [['boost', .35, 0, 1.6]],
    over: [['krasj', .6], ['bom', .9, .2, .8]], crack: [['treff', .8, 0, 1.5]], boom: [['krasj', .6, 0, .7]], bang: [['treff', 1, 0, .8]], empty: [['bom', .45, 0, 1.4]],
    oof: [['au', .8]], yelp: [['au', .9, 0, 1.25]], ko: [['treff', 1], ['au', .8, .12]], strike: [['treff', 1, 0, .8], ['port', .7, .1]] };
  const ENABLED = true;    // the one switch for these sounds
  const KEY = 'sj_nisselyd';
  let on = ENABLED; try { on = ENABLED && localStorage.getItem(KEY) !== '0'; } catch (e) {}
  let ctx = null, master = null, loading = false, loops = null, drive = null, last = 0, heard = false;
  const lastAt = {};
  // the music: three stems of one song, started on the same clock, so they can be turned up and down and stay in time
  const STEMS = ['other', 'bass', 'drums'], LEAD = .025, MUSIC_GAIN = .22, MKEY = 'sj_musikk';   // every song has a short lead-in, then whole bars that loop
  // one song per course: file prefix, tempo and bars in the loop (made by tools/sounds/make_music.py). Without its files a course plays the park song.
  const TRACKS = { park: { f: 'musikk', bpm: 120, bars: 32 }, tirol: { f: 'musikk_tirol', bpm: 112, bars: 28 }, trollstigen: { f: 'musikk_trollstigen', bpm: 104, bars: 26 },
    zermatt: { f: 'musikk_zermatt', bpm: 96, bars: 24 }, dolomittene: { f: 'musikk_dolomittene', bpm: 120, bars: 30 }, niseko: { f: 'musikk_niseko', bpm: 100, bars: 25 },
    grindelwald: { f: 'musikk_grindelwald', bpm: 112, bars: 28 }, floyen: { f: 'musikk_floyen', bpm: 120, bars: 30 }, hoppbakken: { f: 'musikk_hoppbakken', bpm: 128, bars: 32 },
    lofoten: { f: 'musikk_lofoten', bpm: 96, bars: 24 } };
  let musicOn = true; try { musicOn = localStorage.getItem(MKEY) !== '0'; } catch (e) {}
  const tracks = {}; let song = null, pace = 0, duckUntil = 0;
  const step = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  function loadMusic(id) {   // each song is fetched the first time its course is ridden
    id = TRACKS[id] ? id : 'park'; if (tracks[id]) return; const T = tracks[id] = { stems: {}, t0: performance.now(), failed: false };
    for (const name of STEMS) fetch('sounds/spill/' + TRACKS[id].f + '_' + name + '.mp3')
      .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(data => new Promise((ok, no) => ctx.decodeAudioData(data, ok, no)))
      .then(buf => { T.stems[name] = buf; })
      .catch(e => { T.failed = true; console.warn('[musikk]', id, name, e.message || e); });
  }
  const ready = id => !!tracks[id] && STEMS.every(n => tracks[id].stems[n]);
  function startMusic(id) {
    const st = tracks[id].stems, K = TRACKS[id], end = LEAD + K.bars * 240 / K.bpm;
    const bus = ctx.createGain(), filter = ctx.createBiquadFilter(), when = ctx.currentTime + .08;
    bus.gain.value = 0; filter.type = 'lowpass'; filter.frequency.value = 18000; filter.Q.value = .3; filter.connect(bus); bus.connect(master);
    song = { id, bus, filter, parts: {} };
    for (const name of STEMS) {
      const s = ctx.createBufferSource(), g = ctx.createGain();
      s.buffer = st[name]; s.loop = true; s.loopStart = LEAD; s.loopEnd = Math.min(end, st[name].duration);
      g.gain.value = 0; s.connect(g); g.connect(filter); s.start(when, LEAD); song.parts[name] = { s, g };
    }
  }
  function stopMusic() {
    if (!song) return;
    set(song.bus.gain, 0, .08); for (const n in song.parts) song.parts[n].s.stop(ctx.currentTime + .5);
    song = null; pace = 0;
  }
  const sounds = {}, played = {}, levels = {};

  const set = (param, v, tc) => param.setTargetAtTime(v, ctx.currentTime, tc || .08);

  function measure(buf, name) {   // loudness over the parts that make sound, never so loud that the peak clips
    let peak = 0, sum = 0, n = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; if (a > .003) { sum += a * a; n++; } }
    }
    const rms = n ? Math.sqrt(sum / n) : 0;
    return rms ? Math.min(Math.pow(10, LEVEL[name] / 20) / rms, .95 / peak, 14) : 0;
  }
  function seamless(buf) {   // fold the end over the beginning, so that a loop has no click or hole
    const f = Math.floor(buf.sampleRate * .3), len = buf.length - f;
    const out = ctx.createBuffer(buf.numberOfChannels, len, buf.sampleRate);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const a = buf.getChannelData(c), b = out.getChannelData(c);
      b.set(a.subarray(0, len));
      for (let i = 0; i < f; i++) { const k = i / f * Math.PI / 2; b[i] = a[i] * Math.sin(k) + a[len + i] * Math.cos(k); }
    }
    return out;
  }
  function load() {
    if (loading) return; loading = true;
    for (const name of FILES) fetch('sounds/spill/' + name + '.mp3')
      .then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(data => new Promise((ok, no) => ctx.decodeAudioData(data, ok, no)))
      .then(buf => { sounds[name] = { gain: measure(buf, name), buf: LOOPS.includes(name) || DRIVE.includes(name) || name === 'motor' ? seamless(buf) : buf }; })
      .catch(e => console.warn('[nisselyd]', name, e.message || e));
  }
  // a browser only lets sound start from a tap or a key
  function unlock() {
    if (!on) return;
    const C = window.AudioContext || window.webkitAudioContext; if (!C) return;
    if (!ctx) {
      ctx = new C();
      const comp = ctx.createDynamicsCompressor(); comp.connect(ctx.destination);
      master = ctx.createGain(); master.gain.value = 0; master.connect(comp);
      load(); loadMusic('park');
    }
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
  }
  for (const ev of ['pointerdown', 'touchend', 'click', 'keydown']) if (ENABLED) window.addEventListener(ev, unlock, { capture: true, passive: true });

  function source(name, gain, pan, loop, delay, rate) {
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = sounds[name].buf; s.loop = !!loop; if (rate) s.playbackRate.value = rate; g.gain.value = gain; s.connect(g);
    let p = null;
    if (ctx.createStereoPanner) { p = ctx.createStereoPanner(); p.pan.value = pan || 0; g.connect(p); p.connect(master); } else g.connect(master);
    s.start(ctx.currentTime + (delay || 0));
    return { s, g, p };
  }
  function stopLoops() {
    if (!loops) return;
    for (const name in loops) { const l = loops[name]; set(l.g.gain, 0, .1); l.s.stop(ctx.currentTime + .6); }
    loops = null;
  }
  function stopDrive() {
    if (!drive) return;
    for (const name in drive) { const l = drive[name]; set(l.g.gain, 0, .1); l.s.stop(ctx.currentTime + .6); }
    drive = null;
  }
  function stopMotor() {
    if (!engine) return;
    set(engine.g.gain, 0, .12); engine.s.stop(ctx.currentTime + .7); engine = null;
  }
  function stopDiesel() {
    if (!heavy) return;
    set(heavy.g.gain, 0, .12); heavy.s.stop(ctx.currentTime + .7); heavy = null;
  }
  function hold() { if (ctx && master) set(master.gain, 0, .03); heard = false; }
  // if the game stops asking (pause, menu, hidden tab), the sound stops too
  setInterval(() => { if (heard && performance.now() - last > 250) hold(); }, 120);

  window.NisseLyd = {
    get on() { return on; },
    toggle() {
      if (!ENABLED) return false;
      on = !on; try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (e) {}
      if (on) unlock(); else if (ctx) { stopLoops(); stopDrive(); stopMotor(); stopDiesel(); stopMusic(); hold(); }
      return on;
    },
    hold,
    // every frame while the game runs, so that a parcel sound can ring out after he has gone
    alive() {
      if (!on || !ctx) return;
      last = performance.now(); if (!heard) { heard = true; set(master.gain, .9, .05); }
    },
    // every frame while Santa is here: how near he is (0–1), how close to the snow (1 on it), and where he is (-1 left, 1 right)
    ride(near, ground, pan) {
      if (!on || !ctx) return;
      this.alive();
      if (!loops) {
        if (!LOOPS.every(n => sounds[n])) return;
        loops = {}; for (const name of LOOPS) loops[name] = source(name, 0, pan, true);
      }
      const mix = { dombjeller: 1, meier: ground, hover: ground };
      for (const name of LOOPS) {
        levels[name] = mix[name] * near * near;
        set(loops[name].g.gain, sounds[name].gain * levels[name], name === 'dombjeller' ? .12 : .09);
        if (loops[name].p) set(loops[name].p.pan, pan, .1);
      }
    },
    // every frame of the ride: speed 0–1, on the snow (0 or 1), how hard the turn is (0–1)
    drive(speed, ground, turn) {
      if (!on || !ctx) return;
      this.alive();
      if (!drive) {
        if (!DRIVE.every(n => sounds[n])) return;
        drive = {}; for (const name of DRIVE) drive[name] = source(name, 0, 0, true);
      }
      const moving = Math.min(1, speed * 6);
      const mix = { vind: moving * (.12 + .88 * Math.pow(speed, 1.5)) * (ground ? 1 : 1.25), fart: moving * ground * (.4 + .6 * speed), sving: moving * ground * turn };
      for (const name of DRIVE) {
        levels[name] = mix[name];
        set(drive[name].g.gain, sounds[name].gain * mix[name], name === 'vind' ? .18 : .07);
      }
      set(drive.vind.s.playbackRate, .85 + .35 * speed, .2); set(drive.fart.s.playbackRate, .82 + .36 * speed, .12);
    },
    get musicOn() { return musicOn; },
    toggleMusic() {
      musicOn = !musicOn; try { localStorage.setItem(MKEY, musicOn ? '1' : '0'); } catch (e) {}
      if (!musicOn && ctx) stopMusic();
      return musicOn;
    },
    // a new run starts the song from the beginning
    newRun() { if (ctx) { stopMusic(); stopMotor(); stopDiesel(); } },
    // the oncoming piste basher: the snowmobile's engine played slowly and muffled, so that it sounds heavy
    diesel(near, pan) {
      if (!on || !ctx) return;
      levels.diesel = near;
      if (!near) { stopDiesel(); return; }
      this.alive();
      if (!heavy) {
        if (!sounds.motor) return;
        heavy = source('motor', 0, pan, true); heavy.s.playbackRate.value = .5;
        const low = ctx.createBiquadFilter(); low.type = 'lowpass'; low.frequency.value = 700; heavy.s.disconnect(); heavy.s.connect(low); low.connect(heavy.g);
      }
      set(heavy.g.gain, sounds.motor.gain * 1.25 * near * near, .12);
      if (heavy.p) set(heavy.p.pan, pan, .1);
    },
    // the nearest snowmobile, every frame: how near (0–1), which side (-1 to 1) and the pitch; near = 0 when there is none
    motor(near, pan, rate) {
      if (!on || !ctx) return;
      levels.motor = near;
      if (!near) { stopMotor(); return; }
      this.alive();
      if (!engine) { if (!sounds.motor) return; engine = source('motor', 0, pan, true); }
      set(engine.g.gain, sounds.motor.gain * near, .09); set(engine.s.playbackRate, rate, .12);
      if (engine.p) set(engine.p.pan, pan, .08);
    },
    // every frame: speed 0–1, boost, a real flight, over the line, Santa on the course, seconds since the last frame
    music(m) {
      if (!on || !musicOn || !ctx) return;
      this.alive();
      const want = TRACKS[m.level] ? m.level : 'park'; loadMusic(want);
      const W = tracks[want], late = !W || W.failed || performance.now() - W.t0 > 5000;
      const pick = ready(want) ? want : late && ready('park') ? 'park' : null;   // the course's own song; the park song only if it is missing or very slow
      if (song && pick && song.id !== pick) stopMusic();
      if (!song) { if (!pick) return; startMusic(pick); }
      pace += (m.speed - pace) * Math.min(1, m.dt * 1.8);   // follows the speed calmly, so a bump does not pull the drums
      const s = m.boost ? 1 : pace;
      const mix = m.finish ? { other: 1, bass: 0, drums: 0 } : { other: .8 + .2 * s, bass: .12 + .88 * step(.15, .45, s), drums: step(.45, .72, s) };
      if (m.air && !m.finish) { mix.drums *= .08; mix.bass *= .4; }
      for (const name of STEMS) { levels['musikk_' + name] = mix[name]; set(song.parts[name].g.gain, mix[name], m.finish ? .5 : .22); }
      const duck = (m.santa ? .7 : 1) * (performance.now() < duckUntil ? .35 : 1);   // room for his bells, and for a crash
      levels.musikk = duck;
      set(song.bus.gain, MUSIC_GAIN * duck, .12); set(song.filter.frequency, m.air && !m.finish ? 2400 : 18000, .15);
    },
    // who is on the sled
    set who(id) { hero = id; },
    // a shout from the one on the sled: woho, jippi or latter, with a pause between them so it never becomes chatter
    cry(kind, delay, chance) {
      const file = 'stemme_' + hero + '_' + kind;
      if (!on || !ctx || !sounds[file] || (chance && Math.random() > chance)) return false;
      const now = performance.now() + (delay || 0) * 1000;
      if (now - cryAt < (kind === 'jippi' ? 600 : kind === 'latter' ? 1300 : 2600)) return false;
      cryAt = now; this.once(file, 1, 0, delay, .96 + Math.random() * .08);
      return true;
    },
    // one of the game's own sound calls
    fx(name) {
      if (name === 'crash' || name === 'avalanche') duckUntil = performance.now() + 900;
      if (name === 'nissegave') duckUntil = performance.now() + 1300;
      const list = EVENTS[name]; if (!list || !on || !ctx) return;
      const now = performance.now(); if (now - (lastAt[name] || -1e9) < (name === 'gave' ? 55 : 140)) return; lastAt[name] = now;
      // gifts in a row climb the scale, like a little tune; the countdown and the jingles are always at the same pitch
      let pitch = name === 'tell' || name === 'kjor' || name === 'nissegave' ? 1 : .95 + Math.random() * .1;
      if (name === 'gave') { giftRun = now - giftAt < 900 ? Math.min(giftRun + 1, 7) : 0; giftAt = now; pitch = Math.pow(2, [0, 2, 4, 5, 7, 9, 11, 12][giftRun] / 12); }
      for (let [file, vol, delay, rate] of list) {
        if (file === 'au' && sounds['stemme_' + hero + '_au']) { file = 'stemme_' + hero + '_au'; cryAt = now; }   // their own ouch
        this.once(file, vol, 0, delay, (rate || 1) * pitch);
      }
    },
    once(name, vol, pan, delay, rate) {
      if (!on || !ctx || !sounds[name]) return;
      this.alive();
      played[name] = (played[name] || 0) + 1;
      source(name, sounds[name].gain * (vol === undefined ? 1 : vol), pan || 0, false, delay, rate);
    },
    stop() { if (ctx) stopLoops(); },
    // for the test scripts
    state() { return { music: musicOn, song: !!song, stems: Object.keys(stems).length, on, ctx: ctx ? ctx.state : 'none', loaded: Object.keys(sounds).sort(), loops: !!loops, levels: Object.assign({}, levels), played: Object.assign({}, played), master: master ? master.gain.value : 0 }; },
  };
})();
