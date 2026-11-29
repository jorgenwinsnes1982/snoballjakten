/* Snøballjakten julekalender: one course for each day 1-24 December. Original names and layouts.
   lv: hill · len: metres (a multiple of 200) · parts: the 200 m stretches after the start, in order
   bumps / mounds: how rough the ground is · drop: [length, depth] of the steep falls · ai: how fast the rivals are (+ is harder)
   mood: light and weather (SnowFX profiles from Lav and up; the simplest profiles keep their own light)
   The seed makes the course the same for everyone: never change a day's recipe after it has opened, or old times stop being comparable. */
(() => {
  const D = (name, lv, len, parts, o = {}) => Object.assign({ name, lv, len, parts: parts.split(' '), bumps: 1, mounds: 1, drop: [50, 17], ai: 0, mood: 'natt' }, o);
  const list = [
    D('Første snøfall', 'park', 1000, 'vidda skog vidda vidda', { bumps: .6, mounds: .7, drop: [44, 12], ai: -2.2, mood: 'snø' }),
    D('Lykteturen', 'park', 1200, 'vidda slalam skog vidda hopp', { bumps: .7, mounds: .8, drop: [46, 13], ai: -1.9, mood: 'skumring' }),
    D('Granskogen', 'park', 1200, 'skog skog vidda skog skog', { ai: -1.7, mood: 'blåtime' }),
    D('Hoppbakken', 'park', 1200, 'hopp vidda hopp hopp hopp', { mounds: 1.2, ai: -1.5, mood: 'klar' }),
    D('Slalåmlørdag', 'park', 1200, 'slalam vidda slalam slalam slalam', { bumps: .6, ai: -1.3, mood: 'soloppgang' }),
    D('Nissens snarvei', 'tirol', 1200, 'vidda skog hopp vidda skog', { bumps: .8, ai: -1.2, mood: 'natt' }),
    D('Nordlysnatt', 'tirol', 1400, 'vidda hopp slalam vidda hopp skog', { ai: -1.1, mood: 'nordlys' }),
    D('Den store vidda', 'park', 1600, 'vidda vidda vidda hopp vidda vidda vidda', { mounds: 1.3, ai: -1, mood: 'klar' }),
    D('Kuleparken', 'park', 1200, 'vidda hopp vidda slalam vidda', { bumps: 1.55, ai: -.9, mood: 'blåtime' }),
    D('Morgenrøden', 'tirol', 1400, 'slalam skog vidda hopp slalam vidda', { ai: -.8, mood: 'soloppgang' }),
    D('Trange stier', 'park', 1400, 'skog slalam skog skog slalam skog', { bumps: .8, ai: -.7, mood: 'natt' }),
    D('Stupet', 'tirol', 1400, 'vidda vidda hopp vidda vidda vidda', { drop: [58, 24], ai: -.6, mood: 'klar' }),
    D('Luciaturen', 'park', 1600, 'skog vidda slalam hopp skog vidda slalam', { ai: -.5, mood: 'skumring' }),
    D('Snøstormen', 'tirol', 1400, 'skog vidda skog hopp slalam skog', { ai: -.4, mood: 'storm' }),
    D('Dobbel slalåm', 'tirol', 1600, 'slalam slalam hopp slalam slalam vidda slalam', { bumps: .7, ai: -.3, mood: 'blåtime' }),
    D('Storhaugene', 'park', 1600, 'vidda hopp vidda vidda hopp skog vidda', { mounds: 1.55, bumps: .7, ai: -.2, mood: 'soloppgang' }),
    D('Blåtimen', 'park', 1600, 'hopp slalam skog vidda hopp slalam skog', { ai: -.1, mood: 'blåtime' }),
    D('Alpeekspressen', 'tirol', 2000, 'vidda vidda hopp vidda slalam vidda hopp vidda vidda', { bumps: .7, drop: [56, 20], ai: 0, mood: 'klar' }),
    D('Skogsmaraton', 'park', 2000, 'skog skog slalam skog hopp skog skog slalam skog', { ai: .1, mood: 'snø' }),
    D('Lufteturen', 'tirol', 1600, 'hopp hopp vidda hopp hopp vidda hopp', { mounds: 1.4, drop: [56, 22], ai: .2, mood: 'nordlys' }),
    D('Midtvinternatt', 'tirol', 1800, 'skog slalam vidda hopp skog slalam vidda hopp', { ai: .3, mood: 'natt' }),
    D('Juleslalåm', 'park', 1800, 'slalam hopp slalam skog slalam hopp slalam slalam', { bumps: .9, ai: .4, mood: 'klar' }),
    D('Lille julaften', 'tirol', 2000, 'vidda skog hopp slalam skog hopp vidda slalam hopp', { bumps: 1.15, mounds: 1.15, ai: .5, mood: 'snø' }),
    D('Julaftenfinalen', 'tirol', 2400, 'vidda skog hopp slalam vidda skog hopp slalam hopp skog slalam', { bumps: 1.1, mounds: 1.3, drop: [58, 23], ai: .8, mood: 'nordlys' }),
  ];
  list.forEach((d, i) => { d.n = i + 1; d.seed = 261200 + (i + 1) * 37; });
  window.SJ_DAYS = list;
})();
