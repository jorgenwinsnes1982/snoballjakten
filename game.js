
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
/* ---- a road that really turns. The game runs on a straight track (distance along it, and sideways from its middle).
   For Trollstigen the picture is bent when it is drawn: every point is moved to where it lies along the winding road,
   seen from the sled. At the sled nothing moves, so riding, hits and gifts are exactly as before.
   (Technique as in my-3d-runner/utils/worldCurve.js and three.js CurveModifier: patch the shader chunk once.) ---- */
const BEND = { on: { value: 0 }, zero: { value: 0 }, at: { value: new THREE.Vector4() }, map: { value: null } };
{
  Object.defineProperty(THREE.Material.prototype, 'onBeforeCompile', {
    configurable: true,
    get() {
      const mat = this, user = this._userCompile;
      if (this._hook && this._hookFor === user) return this._hook;
      const hook = function (sh, r) {
        sh.uniforms.uBendMap = BEND.map; sh.uniforms.uBendAt = BEND.at;
        // shadows are worked out on the straight track, where light and receivers agree, so the depth passes stay straight
        sh.uniforms.uBendOn = mat.isMeshDepthMaterial || mat.isMeshDistanceMaterial || (mat.userData && mat.userData.noBend) ? BEND.zero : BEND.on;
        if (user) user.call(this, sh, r);
      };
      hook.toString = () => user ? user.toString() : 'plain';   // three tells shader programs apart by this text
      this._hook = hook; this._hookFor = user; return hook;
    },
    set(fn) { this._userCompile = fn; },
  });
  THREE.ShaderChunk.common += `
uniform highp sampler2D uBendMap; uniform float uBendOn; uniform vec4 uBendAt;
vec3 bendPoint(vec3 w) {
  float s = -w.z, sc = clamp(s, -200., 3880.), f = (sc + 200.) * .5; int i = int(f);
  vec4 m = mix(texelFetch(uBendMap, ivec2(i, 0), 0), texelFetch(uBendMap, ivec2(i + 1, 0), 0), f - float(i));   // x, z, heading, curvature
  vec2 ahead = vec2(sin(m.z), -cos(m.z));
  float u = w.x, y = w.y;
  if (u * m.w > 0.) {   // the inside of a bend: pressed together towards its centre, so that nothing folds over itself
    float lim = .93 / max(abs(m.w), .0001), soft = .55 * lim, a = abs(u);
    if (a > soft) {
      u = sign(u) * (soft + (lim - soft) * (1. - exp(-(a - soft) / (lim - soft))));
      float road = mix(texelFetch(uBendMap, ivec2(i, 1), 0).x, texelFetch(uBendMap, ivec2(i + 1, 1), 0).x, f - float(i));
      y = road + (y - road) * exp(-(a - soft) / (.5 * soft));   // and pressed flat, so that the pile cannot stand up as a wall
    }
  }
  vec2 d = m.xy + ahead * (s - sc) + vec2(cos(m.z), sin(m.z)) * u - uBendAt.yz;
  float c = cos(uBendAt.w), n = sin(uBendAt.w);
  return vec3(d.x * c + d.y * n, y, -d.x * n + d.y * c - uBendAt.x);
}
`;
  const flat = 'mvPosition = modelViewMatrix * mvPosition;';
  THREE.ShaderChunk.project_vertex = THREE.ShaderChunk.project_vertex.replace(flat, 'if (uBendOn > .5) { vec4 bentW = modelMatrix * mvPosition; bentW.xyz = bendPoint(bentW.xyz); mvPosition = viewMatrix * bentW; } else ' + flat);
  const spr = /vec4 mvPosition = modelViewMatrix[^;]*;/;
  THREE.ShaderLib.sprite.vertexShader = THREE.ShaderLib.sprite.vertexShader.replace(spr, m => m + '\n if (uBendOn > .5) mvPosition = viewMatrix * vec4(bendPoint(vec3(modelMatrix[3])), 1.);');
  // what is bent is no longer where the culling thinks it is
  for (const fn of ['intersectsObject', 'intersectsSprite']) { const was = THREE.Frustum.prototype[fn]; THREE.Frustum.prototype[fn] = function (o) { return BEND.on.value > 0 || was.call(this, o); }; }
}

/* ================================================================
   Utilities
================================================================ */
/* Feature flags. Everything here is switched off while we stabilise the core loop: the code stays,
   it just doesn't run. Flip to true to bring a feature back. */
const URLP = (() => { const q = new URLSearchParams(location.search), n = k => q.has(k) ? Number(q.get(k)) : null;
  return { seed: n('seed'), at: n('at'), bot: q.get('bot'), headless: q.get('headless') === '1', runs: n('runs') || 1000, lv: q.get('lv'), gfx: q.get('gfx'), mood: q.get('mood'), maxT: n('maxT') || 300 }; })();
const FEATURES = {
  freeSteer: false,   // free steering in Jakt (otherwise lanes only)
  brake: false,       // hold to brake
  mega: false,        // charged giant snowball
  buckets: false,     // thieves throwing paint buckets
  ice: false,         // ice patches
  snowTraps: false,   // snow-heavy branches / snow slide
  boss: false,        // boss thief every third wave
  stagCross: false,   // stag walking across the path
  oncomingGroomers: false,  // groomers driving at you (replaced by runaway reindeer teams)
  groomerRoofs: true,       // standing groomers: a ramp (P) takes you up on the roof
  runawayReindeer: true,    // runaway reindeer teams coming at you in a lane (R)
};
const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
if (isTouch) document.body.classList.add('touch');
const $ = id => document.getElementById(id);
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, k, dt) => lerp(a, b, 1 - Math.exp(-k * dt));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};

/* ================================================================
   Path / terrain math   (forward = -Z, downhill)
================================================================ */
const PATH_HALF = 7.6, LAT_MAX = 7.2;
const FREE_HALF = 15;                                   // free run: about twice as wide
const FW = () => FREE && !PICK ? FREE_HALF - PATH_HALF : 0;      // how far scenery beside the run moves out
const LOF_PARTS = [   // half = half the width of the run · bend = [size of the turns, half-swings in 200 m]
  { id: 'havna', name: '', half: 12, bend: [9, 2] }, { id: 'sundet', name: 'SUNDET', half: 8, bend: [17, 3] },
  { id: 'skjaer', name: 'SKJÆRGÅRDEN', half: 14, bend: [14, 2] }, { id: 'bratta', name: 'BRATTA', half: 10, bend: [22, 2] },
  { id: 'vaer', name: 'FISKEVÆRET', half: 9.5, bend: [15, 3] }, { id: 'moloen', name: 'MOLOEN', half: 7.4, bend: [19, 3] },
  { id: 'spurt', name: 'INNSPURTEN', half: 11.5, bend: [20, 2] }, { id: 'havna', name: '', half: 12, bend: [0, 2] }];
const lofMode = () => FREE && !PICK && LV.id === 'lofoten';
/* Hoppbakken: big kickers with a long hang, every jump measured. The last one is the big one, in front of the stands. */
const hoppMode = () => FREE && !PICK && LV.id === 'hoppbakken';
/* Fløyen – Jul over Bergen: from the top of the mountain down through the forest into town. Flowing and forgiving. */
const flMode = () => FREE && !PICK && LV.id === 'floyen';
const tsMode = () => FREE && !PICK && LV.id === 'trollstigen';
const FL_PARTS = [   // eight stretches of 200 m · half = half the width · bend = [size of the turns, half-swings in 200 m]
  { id: 'f_start', name: '', half: 14, bend: [5, 2] }, { id: 'f_utsikt', name: 'UTSIKTEN', half: 15, bend: [11, 2] },
  { id: 'f_gran', name: 'GRANSKOGEN', half: 12.5, bend: [12, 3] }, { id: 'f_stein', name: 'STEINGJERDET', half: 12, bend: [10, 2] },
  { id: 'f_sving', name: 'SKOGSSVINGENE', half: 11, bend: [19, 3] }, { id: 'f_eventyr', name: 'EVENTYRSKOGEN', half: 13, bend: [13, 3] },
  { id: 'f_hus', name: 'TREHUSENE', half: 11, bend: [9, 2] }, { id: 'f_marked', name: 'JULEMARKEDET', half: 14, bend: [4, 2] },
  { id: 'f_marked', name: 'JULEMARKEDET', half: 14, bend: [0, 2] }];
const flPart = d => FL_PARTS[clamp(Math.floor(d / 200), 0, FL_PARTS.length - 1)];
const FL_CHUTES = [[300, 386], [500, 590], [698, 790], [898, 984], [1100, 1186]];   // narrow runs down the five drops
const flChute = d => FL_CHUTES.reduce((m, [a, b]) => Math.max(m, zss(a - 22, a + 12, d) * (1 - zss(b - 12, b + 22, d))), 0);
function flHalf(d) { const k = flChute(d); return k ? lerp(flWide(d), 7, k) : flWide(d); }
function flWide(d) {
  const k = Math.max(0, Math.floor(d / 200)), a = flPart(d).half, t = d - k * 200;
  if (t < 18 && k > 0) return flPart(d - 200).half + (a - flPart(d - 200).half) * zss(-18, 18, t);
  if (t > 182) return a + (flPart(d + 200).half - a) * zss(182, 218, t);
  return a;
}
function flBend(d) {
  if (d <= 0) return 0;
  const k = Math.floor(d / 200), t = d - k * 200, [A, m] = flPart(d).bend;
  return A * (k % 2 ? -1 : 1) * Math.sin(Math.PI * t / 200) * Math.sin(Math.PI * m * t / 200);
}
/* ---- Trollstigen – the road ------------------------------------------------------------------------------------
   The road's direction every second metre (milliradians, 0 = straight ahead, + = to the right). It is the real road from
   above the first hairpin to below the ninth, shrunk to 1640 m, with the hairpins eased to at least 18 m radius so that
   a sledge can take them. Road geometry © OpenStreetMap contributors (ODbL). */
const TS_N = 2048, TS_LEN = 3000;   // texels in the path texture (every second metre from -200), and the length of the course
const TS_HEAD = [0,0,0,0,0,0,0,-1,-3,-5,-9,-13,-17,-22,-28,-34,-40,-47,-54,-61,-68,-74,-81,-87,-93,-98,-103,-107,-110,-112,-112,-109,-104,-98,-92,-86,-82,-81,-83,-90,-102,-118,-139,-161,-184,-203,-219,-229,-235,-239,-241,-245,-252,-264,-280,-298,-316,-331,-344,-355,-368,-384,-400,-414,-425,-434,-444,-411,-340,-270,-195,-118,-39,40,120,200,282,364,447,530,613,696,779,862,946,1029,1112,1196,1279,1362,1446,1529,1612,1695,1778,1860,1942,2023,2104,2184,2263,2341,2418,2480,2510,2528,2536,2540,2540,2541,2541,2542,2543,2544,2544,2545,2546,2546,2548,2551,2555,2560,2565,2569,2572,2574,2575,2578,2583,2591,2602,2612,2622,2629,2633,2637,2641,2646,2651,2656,2659,2662,2663,2664,2664,2664,2664,2664,2663,2662,2660,2656,2652,2648,2645,2643,2642,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2641,2642,2643,2646,2651,2658,2666,2677,2688,2701,2716,2732,2750,2768,2786,2802,2816,2826,2833,2839,2848,2859,2874,2891,2907,2924,2941,2960,2981,3000,3017,3033,3049,3066,3083,3098,3110,3116,3119,3119,3114,3105,3089,3066,3037,3007,2978,2952,2932,2917,2907,2901,2895,2888,2877,2864,2849,2835,2823,2813,2803,2792,2780,2768,2759,2754,2751,2752,2758,2767,2782,2799,2817,2834,2849,2865,2882,2901,2921,2939,2956,2974,2992,3010,3026,3037,3044,3047,3048,3046,3043,3037,3028,3016,3002,2987,2967,2944,2916,2884,2850,2816,2784,2754,2725,2698,2673,2652,2636,2629,2628,2635,2645,2658,2670,2681,2692,2706,2727,2753,2783,2810,2832,2846,2854,2859,2864,2871,2878,2886,2892,2898,2904,2911,2920,2930,2939,2946,2951,2955,2958,2963,2970,2979,2988,2996,3001,3004,3006,3006,3006,3006,3006,3006,3007,3008,3012,3019,3031,3050,2984,2918,2848,2773,2696,2617,2538,2459,2378,2297,2215,2132,2048,1965,1882,1799,1716,1632,1549,1466,1382,1299,1216,1132,1049,966,883,800,718,636,555,474,393,314,236,158,100,69,53,46,43,43,43,43,43,43,43,43,43,43,43,42,42,39,36,30,22,15,9,4,2,0,-2,-5,-10,-18,-27,-36,-44,-51,-58,-66,-75,-86,-95,-102,-106,-109,-110,-110,-110,-110,-110,-110,-110,-110,-110,-109,-109,-109,-109,-108,-107,-104,-101,-97,-92,-89,-87,-85,-85,-84,-84,-82,-79,-73,-63,-49,-32,-11,9,27,42,52,59,65,72,78,85,90,93,94,95,95,95,95,95,95,93,91,86,80,73,66,61,57,55,54,54,53,51,48,42,35,25,13,1,-9,-18,-25,-33,-44,-60,-78,-98,-116,-133,-145,-148,-124,-50,22,99,177,256,336,418,499,580,662,745,828,911,994,1078,1161,1244,1327,1411,1494,1577,1661,1744,1827,1910,1993,2076,2158,2241,2323,2405,2486,2566,2646,2723,2801,2854,2896,2925,2943,2961,2961,2960,2959,2954,2946,2934,2918,2901,2886,2874,2864,2855,2843,2828,2812,2797,2785,2778,2774,2771,2767,2762,2755,2746,2737,2730,2726,2725,2725,2728,2732,2737,2742,2745,2747,2749,2752,2757,2765,2776,2788,2800,2810,2816,2819,2820,2821,2821,2821,2821,2821,2821,2821,2821,2821,2822,2823,2824,2826,2828,2829,2831,2832,2832,2833,2833,2834,2835,2836,2837,2837,2837,2838,2839,2840,2843,2847,2852,2856,2862,2867,2872,2878,2883,2887,2889,2891,2892,2894,2899,2910,2928,2954,2985,3016,3044,3070,3089,3094,3079,3009,2942,2867,2790,2712,2634,2555,2475,2393,2310,2227,2144,2061,1977,1894,1811,1727,1644,1561,1477,1394,1311,1228,1144,1061,978,895,812,730,648,567,486,406,327,249,173,117,71,36,4,-17,-20,-22,-23,-23,-23,-20,-14,-3,15,39,64,85,101,111,116,117,118,117,118,123,135,158,204,273,347,423,501,579,658,738,819,901,984,1067,1150,1234,1317,1400,1483,1566,1650,1733,1816,1900,1983,2066,2149,2232,2314,2396,2478,2560,2641,2722,2801,2878,2958,3021,3076,3121,3156,3195,3211,3205,3194,3183,3171,3157,3139,3120,3100,3079,3059,3040,3020,2998,2970,2937,2898,2857,2819,2788,2766,2753,2747,2744,2742,2740,2734,2725,2709,2668,2618,2566,2505,2434,2358,2277,2198,2122,2054,1995,1938,1887,1868,1852,1834,1808,1767,1709,1638,1562,1492,1434,1388,1354,1330,1314,1304,1300,1298,1297,1297,1297,1296,1295,1293,1291,1288,1285,1283,1282,1281,1280,1279,1278,1275,1272,1268,1265,1262,1261,1260,1260,1260,1259,1257,1253,1247,1238,1228,1219,1212,1207,1204,1203,1201,1198,1194,1188,1182,1177,1173,1171,1170,1169,1169,1168,1168,1165,1160,1150,1136,1117,1101,1066,1009,932,850,768,687,605,523,441,359,277,195,113,31,-51,-133,-215,-297,-379,-461,-543,-625,-707,-789,-871,-952,-1034,-1116,-1198,-1280,-1362,-1444,-1526,-1608,-1690,-1772,-1854,-1936,-2018,-2100,-2182,-2264,-2346,-2428,-2510,-2592,-2674,-2756,-2838,-2919,-3001,-3083,-3165,-3247,-3329,-3411,-3488,-3544,-3580,-3596,-3596,-3620,-3646,-3673,-3696,-3713,-3724,-3730,-3733,-3736,-3742,-3749,-3759,-3769,-3778,-3784,-3788,-3790,-3790,-3790,-3791,-3791,-3791,-3791,-3791,-3790,-3790,-3788,-3785,-3779,-3770,-3760,-3752,-3745,-3744,-3752,-3786,-3860,-3934,-4009,-4087,-4166,-4246,-4327,-4408,-4489,-4571,-4654,-4737,-4820,-4903,-4986,-5070,-5153,-5236,-5319,-5403,-5486,-5569,-5652,-5736,-5819,-5902,-5985,-6067,-6148,-6230,-6310,-6391,-6470,-6546,-6621,-6686,-6731,-6762,-6781,-6800,-6798,-6797,-6797,-6797,-6797,-6795,-6791,-6784,-6772,-6757,-6739,-6722,-6705,-6688,-6668,-6648,-6628,-6609,-6592,-6574,-6554,-6530,-6506,-6482,-6460,-6440,-6422,-6406,-6392,-6381,-6372,-6367,-6364,-6363,-6364,-6366,-6370,-6377,-6386,-6395,-6403,-6409,-6414,-6418,-6422,-6427,-6433,-6440,-6449,-6462,-6476,-6445,-6380,-6310,-6237,-6160,-6082,-6002,-5922,-5841,-5760,-5679,-5596,-5514,-5431,-5348,-5265,-5182,-5098,-5015,-4932,-4848,-4765,-4682,-4599,-4516,-4432,-4350,-4267,-4185,-4104,-4022,-3941,-3862,-3782,-3706,-3631,-3569,-3530,-3503,-3486,-3472,-3472,-3472,-3472,-3472,-3472,-3472,-3472,-3472,-3472,-3472,-3472,-3472,-3473,-3474,-3477,-3481,-3489,-3498,-3508,-3520,-3536,-3555,-3580,-3608,-3640,-3672,-3702,-3729,-3753,-3773,-3792,-3809,-3824,-3837,-3846,-3851,-3853,-3854,-3854,-3854,-3854,-3854,-3853,-3851,-3847,-3842,-3836,-3831,-3826,-3824,-3822,-3821,-3819,-3815,-3806,-3791,-3771,-3748,-3728,-3712,-3702,-3698,-3697,-3700,-3708,-3721,-3738,-3760,-3785,-3828,-3873,-3930,-3998,-4074,-4155,-4237,-4316,-4391,-4464,-4537,-4607,-4672,-4731,-4785,-4837,-4889,-4939,-4984,-5021,-5050,-5074,-5095,-5114,-5130,-5142,-5148,-5151,-5152,-5152,-5150,-5146,-5139,-5129,-5117,-5102,-5086,-5071,-5056,-5042,-5029,-5016,-5005,-4994,-4986,-4980,-4977,-4975,-4974,-4972,-4970,-4967,-4964,-4959,-4953,-4943,-4931,-4916,-4901,-4887,-4874,-4862,-4849,-4832,-4809,-4783,-4757,-4734,-4717,-4703,-4690,-4675,-4660,-4646,-4634,-4624,-4614,-4604,-4598,-4598,-4609,-4681,-4750,-4824,-4900,-4978,-5057,-5136,-5216,-5297,-5379,-5461,-5544,-5627,-5710,-5793,-5876,-5960,-6043,-6126,-6210,-6293,-6376,-6459,-6542,-6625,-6707,-6789,-6870,-6952,-7032,-7112,-7190,-7266,-7339,-7407,-7452,-7483,-7499,-7511,-7509,-7477,-7465,-7459,-7456,-7455,-7455,-7456,-7460,-7465,-7474,-7486,-7500,-7519,-7543,-7572,-7604,-7636,-7664,-7688,-7709,-7727,-7742,-7754,-7760,-7764,-7765,-7766,-7766,-7766,-7766,-7766,-7766,-7766,-7766,-7766,-7766,-7766,-7766,-7766,-7765,-7763,-7758,-7750,-7738,-7723,-7704,-7682,-7654,-7618,-7573,-7520,-7462,-7401,-7338,-7272,-7203,-7134,-7065,-6997,-6929,-6864,-6803,-6750,-6709,-6678,-6657,-6644,-6637,-6634,-6633,-6633,-6636,-6642,-6656,-6681,-6719,-6675,-6617,-6552,-6483,-6409,-6333,-6257,-6180,-6101,-6021,-5938,-5856,-5773,-5690,-5607,-5524,-5441,-5358,-5274,-5191,-5108,-5025,-4942,-4858,-4776,-4693,-4610,-4529,-4449,-4371,-4293,-4217,-4143,-4072,-4002,-3967,-3948,-3945,-3946,-3967,-3988,-4008,-4031,-4058,-4089,-4127,-4169,-4215,-4262,-4312,-4362,-4415,-4469,-4521,-4568,-4605,-4634,-4656,-4675,-4693,-4712,-4730,-4751,-4773,-4799,-4826,-4851,-4871,-4887,-4901,-4915,-4928,-4940,-4948,-4948,-4948,-4949,-4949,-4949,-4950,-4950,-4950,-4951,-4951,-4952,-4952,-4953,-4954,-4954,-4955,-4955,-4956,-4956,-4957,-4957,-4958,-4958,-4959,-4959,-4959,-4959,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960,-4960];
const TS_PATH = (() => {   // x, z, heading every second metre from -200 to 1848
  const head = s => { const i = Math.max(0, Math.min(TS_HEAD.length - 2, s / 2)), k = Math.floor(i); return (TS_HEAD[k] + (TS_HEAD[k + 1] - TS_HEAD[k]) * (i - k)) / 1000; };
  const out = new Float32Array(TS_N * 8); let x = 0, z = 200;   // row 0: the road; row 1: its height, filled in when the course starts
  for (let i = 0; i < TS_N; i++) { const s = -200 + i * 2, h = head(s); out[i * 4] = x; out[i * 4 + 1] = z; out[i * 4 + 2] = h; out[i * 4 + 3] = (head(s + 4) - head(s - 4)) / 8; const m = head(s + 1); x += 2 * Math.sin(m); z -= 2 * Math.cos(m); }
  return out;
})();
const tsAt = (d, k) => { const f = Math.max(0, Math.min(TS_N - 2, (d + 200) / 2)), i = Math.floor(f); return TS_PATH[i * 4 + k] + (TS_PATH[i * 4 + 4 + k] - TS_PATH[i * 4 + k]) * (f - i); };
const tsHeading = d => tsAt(d, 2), tsTurn = d => tsAt(d, 3);   // radians, and radians per metre (+: to the right)
function tsPlace(u, d, out) {   // the same bending as in the shader, for the camera
  const h = tsAt(d, 2), k = tsAt(d, 3); let w = u;
  if (w * k > 0) { const lim = .93 / Math.max(Math.abs(k), 1e-4), soft = .55 * lim, a = Math.abs(w); if (a > soft) w = Math.sign(w) * (soft + (lim - soft) * (1 - Math.exp(-(a - soft) / (lim - soft)))); }
  const dx = tsAt(d, 0) + Math.cos(h) * w - BEND.at.value.y, dz = tsAt(d, 1) + Math.sin(h) * w - BEND.at.value.z, c = Math.cos(BEND.at.value.w), n = Math.sin(BEND.at.value.w);
  out.x = dx * c + dz * n; out.z = -dx * n + dz * c - BEND.at.value.x; return out;
}
function updateBend() {
  const on = LV.id === 'trollstigen' && !PICK;
  BEND.on.value = on ? 1 : 0; if (!on) return;
  if (!BEND.map.value) { const t = new THREE.DataTexture(TS_PATH, TS_N, 2, THREE.RGBAFormat, THREE.FloatType); BEND.map.value = t; }
  if (BEND.heightFor !== CFG) { BEND.heightFor = CFG; for (let i = 0; i < TS_N; i++) TS_PATH[(TS_N + i) * 4] = cy(200 - i * 2); BEND.map.value.needsUpdate = true; }   // the road's height, for pressing the inside of a bend flat
  const d = -P.z; BEND.at.value.set(d, tsAt(d, 0), tsAt(d, 1), tsAt(d, 2));
}
const TS_BRIDGE = 1707, TS_CROSS = 1872, TS_SPAN = 23;   // the bridge, and where the road below it passes under it
const TS_JUMPS = [{ d: 250, L: 10, H: 1.9, big: true }, { d: 520, L: 8, H: 1.2 }, { d: 830, L: 10, H: 1.9, big: true }, { d: 1230, L: 8, H: 1.2 }, { d: 2055, L: 8, H: 1.2 }];   // big kickers and soft humps, each on a straight
const TS_KIND = ['ts_plata', 'ts_ovre', 'ts_hyller', 'ts_nedre', 'ts_heng', 'ts_nedre', 'ts_hyller', 'ts_ovre', 'ts_nedre', 'ts_hyller', 'ts_skog', 'ts_heng', 'ts_nedre', 'ts_dal', 'ts_dal', 'ts_dal'];
const TS_NAME = ['', 'ØVRE SERPENTINER', 'FJELLHYLLENE', 'HÅRNÅLENE', 'TROLLHENGET', 'SVINGENE', 'ELVEKANTEN', 'MIDTVEIEN', 'STIGFOSSEN', 'NEDRE SERPENTINER', 'DYPE DALEN', 'TROLLSKOGEN', 'KLIPPEKANTEN', 'SNØRASET', 'DALFINALEN', 'DALFINALEN'];
const TS_PARTS = TS_KIND.map((id, i) => ({ id: i === Math.floor(TS_BRIDGE / 200) ? 'ts_foss' : id, name: i === Math.floor(TS_BRIDGE / 200) ? 'STIGFOSSEN' : TS_NAME[i] === 'STIGFOSSEN' ? 'ELVEKANTEN' : TS_NAME[i] }));
const tsPart = d => TS_PARTS[clamp(Math.floor(d / 200), 0, TS_PARTS.length - 1)];
function tsHalf(d) {   // a road: about 15 metres, a little more in the hairpins and over the jump, narrower on the bridge
  const bend = Math.min(1, Math.abs(tsTurn(d)) * 24), jump = Math.max(...TS_JUMPS.map(j => zss(j.d - 60, j.d - 20, d) * (1 - zss(j.d + 50, j.d + 90, d))));
  const a = 7.2 + bend * 1.1 + jump * .7, pinch = zss(TS_BRIDGE - 50, TS_BRIDGE - 22, d) * (1 - zss(TS_BRIDGE + 22, TS_BRIDGE + 50, d));
  return lerp(lerp(a, 5.6, pinch), 10, zss(TS_LEN - 25, TS_LEN, d));   // room to stop beyond the finish
}
// which side the mountain stands on (+1: +u, -1: -u): always the side that is uphill. At the top of a hairpin neither
const tsWall = d => d < 40 || d > TS_LEN - 10 ? 0 : clamp(Math.sin(tsHeading(d)) * 1.7, -1, 1) * zss(40, 90, d) * (1 - zss(TS_LEN - 40, TS_LEN - 10, d));
const tsNearBridge = (d, r = 22) => Math.abs(d - TS_BRIDGE) < r || Math.abs(d - TS_CROSS) < r;   // by the bridge, or by the stretch that passes under it
const tsBendy = (d, r = 8) => Math.max(Math.abs(tsTurn(d - r)), Math.abs(tsTurn(d)), Math.abs(tsTurn(d + r))) > .018;   // in or right by a hairpin
// gift trails: [from metres, how many, side]. None in front of the jump, none where you land
const TS_TRAILS = [[395, 12, -1], [545, 8, 1], [630, 8, -1], [950, 8, -1], [1175, 10, 1], [1620, 12, -1], [1925, 8, 1], [2005, 10, -1], [2260, 8, 1], [2380, 10, -1], [2860, 12, 1]];
const FL_BRIDGE = 762;                                                   // metres: the stone bridge over the stream
const FL_JUMPS = [{ d: 518, L: 8, H: 1.25 }, { d: 1118, L: 8, H: 1.2 }];     // two snow humps, where the hill falls away
const FL_OPEN = [[-90, 74], [196, 392], [872, 972], [1150, 1214]];          // where the forest opens on the left and you see the town
const flOpen = d => FL_OPEN.reduce((m, [a, b]) => Math.max(m, zss(a - 16, a + 34, d) * (1 - zss(b - 34, b + 16, d))), 0);
// gift trails: [from metres, how many, side]. Gentle and never in front of a jump
const FL_TRAILS = [[70, 10, 1], [240, 14, -1], [420, 12, 1], [620, 12, -1], [862, 14, 1], [962, 10, -1], [1022, 12, 1], [1250, 14, -1], [1360, 14, 1], [1470, 12, -1]];
/* Zermatt – Matterhorn: from the top station at Gornergrat past the frozen Riffelsee, Riffelalp and Findeln into Zermatt.
   Heights and the walking direction come from OpenStreetMap (© OpenStreetMap contributors, ODbL). The Matterhorn stands ahead
   on the left at the start and drifts slowly round to the left. */
const zmMode = () => FREE && !PICK && LV.id === 'zermatt';
const ZM_PARTS = [   // ten stretches of 200 m (and one more for the run-out) · half = half the width · bend = [size of the turns, half-swings in 200 m]; the turns follow the real railway line (see ZM_SIGN)
  { id: 'z_topp', name: '', half: 14, bend: [6, 2] }, { id: 'z_rygg', name: 'RIFFELSEE', half: 14, bend: [10, 2] },
  { id: 'z_sjo', name: 'MOT RIFFELBERG', half: 12, bend: [18, 2] }, { id: 'z_stup', name: 'RIFFELBERG', half: 10.5, bend: [12, 2] },
  { id: 'z_lerk', name: 'LERKESKOGEN', half: 11.5, bend: [12, 2] }, { id: 'z_alp', name: 'RIFFELALP', half: 12, bend: [14, 2] },
  { id: 'z_findeln', name: 'FINDELN', half: 10, bend: [14, 2] }, { id: 'z_skog', name: 'FINDELNSKOGEN', half: 11, bend: [18, 2] },
  { id: 'z_by', name: 'ZERMATT', half: 11.5, bend: [12, 2] }, { id: 'z_marked', name: 'JULEMARKEDET', half: 14, bend: [4, 2] },
  { id: 'z_marked', name: 'JULEMARKEDET', half: 14, bend: [0, 2] }];
const ZM_SIGN = [-1, 1, 1, -1, -1, -1, 1, 1, -1, -1, 1];   // which way each stretch turns first: right (+) at Riffelberg and Findeln, left (-) above Riffelalp
const zmPart = d => ZM_PARTS[clamp(Math.floor(d / 200), 0, ZM_PARTS.length - 1)];
const ZM_CHUTES = [[300, 386], [700, 786], [1100, 1186], [1500, 1586]];   // narrow runs down the steps
const zmChute = d => ZM_CHUTES.reduce((m, [a, b]) => Math.max(m, zss(a - 22, a + 12, d) * (1 - zss(b - 12, b + 22, d))), 0);
function zmWide(d) {
  const k = Math.max(0, Math.floor(d / 200)), a = zmPart(d).half, t = d - k * 200;
  if (t < 18 && k > 0) return zmPart(d - 200).half + (a - zmPart(d - 200).half) * zss(-18, 18, t);
  if (t > 182) return a + (zmPart(d + 200).half - a) * zss(182, 218, t);
  return a;
}
function zmHalf(d) { const k = zmChute(d); return k ? lerp(zmWide(d), 8.4, k) : zmWide(d); }
function zmBend(d) {
  if (d <= 0) return 0;
  const k = Math.floor(d / 200), t = d - k * 200, [A, m] = zmPart(d).bend;
  return A * (ZM_SIGN[k] || 1) * Math.sin(Math.PI * t / 200) * Math.sin(Math.PI * m * t / 200);
}
const ZM_JUMPS = [{ d: 585, L: 11, H: 2.6, big: true }, { d: 860, L: 10, H: 2.2 }, { d: 1094, L: 12, H: 3.0, big: true }, { d: 1221, L: 10, H: 2.2 }, { d: 1404, L: 10, H: 2.6, big: true }, { d: 1657, L: 10, H: 2.2 }];   // snow kickers: off the frozen lake, the ledge at 900, the big one at 1094 that throws you off the edge toward Riffelalp, then one before each step
const ZM_OPEN = [[130, 1130]];                                            // the hillside falls away on the left: the view of the Matterhorn
const zmOpen = d => ZM_OPEN.reduce((m, [a, b]) => Math.max(m, zss(a - 16, a + 34, d) * (1 - zss(b - 34, b + 16, d))), 0);
const zmLake = d => zss(268, 290, d) * (1 - zss(345, 368, d));   // Riffelsee lies on the left 300 m past Rotenboden (OSM): frozen and flat
const zmIce = (u, z) => LV.id === 'zermatt' && u < 0 && !PICK ? zmLake(-z) * zss(0, 2, -u - halfW(z) - 2.5) * .9 : 0;   // blue ice on the lake
const ZM_RELIEF = [0.0,0.39,1.21,2.24,2.29,2.44,3.04,3.42,2.88,1.29,-0.37,-1.9,-2.85,-3.59,-4.26,-4.55,-4.21,-3.29,-2.39,-1.55,-0.63,0.34,1.16,1.69,1.58,0.74,-0.67,-2.35,-4.15,-5.82,-6.98,-7.52,-7.57,-7.46,-7.56,-8.12,-9.08,-10.2,-11.47,-12.78,-13.78,-14.15,-13.8,-12.95,-11.61,-10.09,-8.38,-7.0,-6.38,-6.51,-7.36,-8.51,-9.96,-11.41,-12.56,-13.33,-13.48,-13.13,-12.48,-11.67,-11.04,-11.02,-11.92,-14.26,-17.44,-20.47,-22.43,-22.98,-23.02,-22.2,-20.43,-19.23,-18.85,-19.73,-21.12,-22.52,-23.21,-23.4,-23.35,-22.6,-21.12,-19.8,-19.45,-19.49,-19.53,-19.43,-18.93,-17.48,-15.48,-13.48,-11.48,-9.47,-7.47,-5.47,-3.68,-2.34,-1.37,-1.03,-1.38,-1.92,-2.05,-1.8,-1.93,-2.0,-1.76,-1.58,-2.3,-4.59,-7.69,-10.32,-12.66,-14.01,-13.79,-11.79,-9.79,-7.79,-5.79,-4.45,-4.98,-6.78,-9.16,-12.1,-14.31,-15.21,-14.83,-13.63,-12.39,-11.12,-10.31,-10.54,-11.74,-13.66,-15.47,-17.1,-18.53,-19.26,-19.15,-18.21,-17.59,-18.3,-20.26,-23.45,-26.64,-29.82,-32.96,-33.32,-32.58,-30.96,-28.96,-27.68,-28.32,-30.38,-32.22,-33.84,-35.07,-35.86,-36.41,-36.9,-37.28,-37.57,-37.73,-37.74,-37.58,-37.4,-37.29,-37.14,-36.7,-36.05,-35.33,-34.49,-33.3,-31.43,-29.42,-27.42,-25.42,-24.03,-23.65,-23.06,-22.27,-22.19,-22.42,-22.01,-20.42,-19.28,-18.98,-18.62,-17.78,-16.77,-16.27,-15.96,-15.47,-14.73,-13.53,-11.82,-10.0,-8.52,-7.15,-5.53,-3.79,-1.99,0.01];   // every 10 m: how far the real slope (smoothed, from the railway line: 1605-3031 m over 8.76 km) departs from a plain slope of .3
const zmRelief = d => { const f = Math.max(0, Math.min(200, d / 10)), i = Math.min(199, Math.floor(f)); return .6 * (ZM_RELIEF[i] + (ZM_RELIEF[i + 1] - ZM_RELIEF[i]) * (f - i)) + Math.max(0, d - 2000) * -.04; };
const ZM_RAIL = 1110;                                                     // the rack railway runs beside the way down to here
const ZM_TRAILS = [[70, 10, 1], [260, 14, -1], [430, 16, 1], [620, 10, -1], [860, 12, 1], [1060, 14, -1], [1230, 10, 1], [1420, 12, -1], [1620, 14, 1], [1780, 12, -1]];
/* Dolomittene – Tre Cime: from Forcella Lavaredo past Rifugio Locatelli, through the narrow Forcella Col di Mezzo to Rifugio Auronzo, under the three towers.
   Path form and heights: OpenStreetMap (© OpenStreetMap contributors, ODbL) + Open-Meteo elevation (DEM ~90 m). The real way is a plateau that falls only ~110 m
   over 3.9 km: the game adds the fall and keeps the real ups and downs (DL_RELIEF). Tools: tools/blender/dolomittene.py, tools/patch/dolomittene_patch.py. */
const dlMode = () => FREE && !PICK && LV.id === 'dolomittene';
const DL_PARTS = [   // ten stretches of 200 m and a run-out · half = half the width · bend = [size of the turns, half-swings in 200 m]
  { id: 'd_forcella', name: '', half: 14, bend: [16, 1] }, { id: 'd_locatelli', name: 'LOCATELLI', half: 12.5, bend: [10, 2] },
  { id: 'd_nord', name: 'NORDVEGGEN', half: 11, bend: [13, 2] }, { id: 'd_skred', name: 'SKREDET', half: 12, bend: [13, 2] },
  { id: 'd_plato', name: 'PLATÅET', half: 13.5, bend: [11, 2] }, { id: 'd_col', name: 'COL DI MEZZO', half: 10.5, bend: [7, 1] },
  { id: 'd_stein', name: 'STEINDALEN', half: 12, bend: [14, 2] }, { id: 'd_opp', name: 'MOT AURONZO', half: 11.5, bend: [12, 2] },
  { id: 'd_hytte', name: 'RIFUGIO AURONZO', half: 12.5, bend: [5, 2] }, { id: 'd_hytte', name: 'RIFUGIO AURONZO', half: 13.5, bend: [3, 2] },
  { id: 'd_hytte', name: 'RIFUGIO AURONZO', half: 14, bend: [0, 2] }];
const DL_SIGN = [-1, 1, 1, -1, 1, -1, -1, -1, 1, 1, 1];   // which way each stretch turns first (the real way turns left above Locatelli and at Col di Mezzo)
const dlPart = d => DL_PARTS[clamp(Math.floor(d / 200), 0, DL_PARTS.length - 1)];
const DL_CHUTES = [[300, 380], [500, 600], [1075, 1195], [1520, 1590]];   // narrow passes between vertical rock walls: Nordveggen and Forcella Col di Mezzo are the big ones
const dlChute = d => DL_CHUTES.reduce((m, [a, b]) => Math.max(m, zss(a - 22, a + 12, d) * (1 - zss(b - 12, b + 22, d))), 0);
function dlWide(d) {
  const k = Math.max(0, Math.floor(d / 200)), a = dlPart(d).half, t = d - k * 200;
  if (t < 18 && k > 0) return dlPart(d - 200).half + (a - dlPart(d - 200).half) * zss(-18, 18, t);
  if (t > 182) return a + (dlPart(d + 200).half - a) * zss(182, 218, t);
  return a;
}
function dlHalf(d) { const k = dlChute(d); return k ? lerp(dlWide(d), 8.4, k) : dlWide(d); }
function dlBend(d) {
  if (d <= 0) return 0;
  const k = Math.floor(d / 200), t = d - k * 200, [A, m] = dlPart(d).bend;
  return A * (DL_SIGN[k] || 1) * Math.sin(Math.PI * t / 200) * Math.sin(Math.PI * m * t / 200);
}
const DL_JUMPS = [{ d: 716, L: 10, H: 2.1, big: true }, { d: 1000, L: 8, H: 1.2 }, { d: 1316, L: 12, H: 2.7, big: true }, { d: 1716, L: 10, H: 2.2, big: true }];   // big kickers at the lip of the drops on Skredet, Steindalen (the wow jump, towards the sunset) and Mot Auronzo, and a soft hump on Col di Mezzo
const DL_OPEN = [[0, 280], [420, 480], [620, 1060], [1215, 1500], [1610, 1990]];   // the slope falls away on the left: the towers show
const dlOpen = d => DL_OPEN.reduce((m, [a, b]) => Math.max(m, zss(a - 16, a + 34, d) * (1 - zss(b - 34, b + 16, d))), 0);
const DL_RELIEF = [0.00,-0.23,-1.17,-2.98,-5.47,-8.13,-10.08,-9.31,-8.18,-7.46,-7.87,-10.17,-14.28,-19.35,-24.44,-28.68,-31.26,-32.59,-33.13,-33.24,-33.28,-33.58,-33.98,-34.32,-34.56,-34.65,-34.55,-33.89,-32.80,-31.72,-31.13,-31.47,-33.26,-36.29,-39.80,-43.05,-45.29,-46.00,-45.63,-44.61,-43.37,-42.34,-41.80,-41.41,-41.10,-40.86,-40.67,-40.48,-39.90,-39.24,-38.93,-39.42,-41.18,-44.77,-49.65,-54.93,-59.71,-63.09,-65.09,-66.30,-66.83,-66.79,-66.30,-65.12,-63.01,-60.45,-57.91,-55.87,-54.53,-53.35,-52.46,-52.08,-52.40,-53.72,-56.45,-60.00,-63.65,-66.66,-68.37,-69.04,-69.02,-68.53,-67.76,-66.90,-65.63,-63.91,-62.08,-60.45,-59.36,-58.94,-58.98,-59.28,-59.65,-59.91,-60.00,-60.12,-60.21,-60.23,-60.11,-59.81,-59.37,-58.81,-58.16,-57.43,-56.61,-55.54,-54.34,-53.19,-52.29,-51.80,-51.59,-51.60,-51.89,-52.54,-53.61,-55.51,-58.14,-60.94,-63.38,-64.90,-65.09,-64.25,-62.92,-61.64,-60.94,-61.21,-62.16,-63.46,-64.80,-65.86,-66.44,-66.84,-67.06,-67.02,-66.68,-65.97,-65.02,-63.79,-62.19,-60.14,-57.54,-53.91,-49.49,-44.87,-40.65,-37.42,-35.49,-34.46,-33.87,-33.23,-32.09,-29.99,-27.07,-23.95,-21.27,-19.65,-19.78,-21.76,-24.66,-27.48,-29.22,-28.93,-26.60,-23.12,-19.45,-16.55,-15.33,-15.90,-17.55,-19.54,-21.18,-21.74,-21.03,-19.55,-17.76,-16.13,-15.14,-15.10,-15.73,-16.60,-17.29,-17.38,-16.42,-14.51,-12.20,-10.08,-8.73,-8.71,-10.03,-12.05,-14.11,-15.56,-15.79,-15.03,-13.63,-11.88,-10.03,-8.16,-5.22,-2.20,0.00];   // the real ups and downs of the way (Open-Meteo heights, game metres, every 10 m)
const DL_STUP = [[425, 500, 14], [1010, 1110, 14], [1385, 1500, 34]];   // [from, to, extra fall in metres]: long steep runs
const dlStup = d => DL_STUP.reduce((m, [a, b, h]) => m + h * zss(a, b, d), 0);
const dlRelief = d => { const f = Math.max(0, Math.min(200, d / 10)), i = Math.min(199, Math.floor(f)); return DL_RELIEF[i] + (DL_RELIEF[i + 1] - DL_RELIEF[i]) * (f - i) - dlStup(d) + Math.max(0, d - 2000) * -.04; };
const DL_TRAILS = [[60, 10, 1], [225, 14, -1], [275, 8, 1], [420, 16, 1], [610, 14, -1], [650, 12, 1], [810, 14, 1], [858, 10, -1], [1045, 12, 1], [1088, 16, -1], [1150, 16, 1], [1215, 16, 1], [1262, 10, -1], [1400, 14, -1], [1446, 14, 1], [1610, 14, 1], [1655, 12, -1], [1800, 14, 1], [1850, 12, -1], [1900, 12, 1]];
/* Grindelwald – Alpeekspressen: the long sled run from the Faulhorn side past Bachläger, Waldspitz and Bort down into Grindelwald, with the Eiger north face ahead
   on the right. The line, heights and bends come from OpenStreetMap (© OpenStreetMap contributors, ODbL) and Open-Meteo elevation data: 10.0 km, 2240 -> 1128 m,
   squeezed into 2000 game metres (one stretch = 1000 m of the real run). The easiest theme course: wide, long, soft bends. */
const gwMode = () => FREE && !PICK && LV.id === 'grindelwald';
const GW_PARTS = [   // ten stretches of 200 m (and one for the run-out) · half = half the width · bend = [size of the turns, half-swings in 200 m]
  { id: 'g_faulhorn', name: '', half: 16, bend: [10, 1] }, { id: 'g_bachlager', name: 'BACHLÄGER', half: 16, bend: [16, 1] },
  { id: 'g_waldspitz', name: 'WALDSPITZ', half: 15.5, bend: [17, 2] }, { id: 'g_svingene', name: 'SVINGENE', half: 15, bend: [26, 1] },
  { id: 'g_nodhalten', name: 'NODHALTEN', half: 14.5, bend: [17, 2] }, { id: 'g_granskogen', name: 'GRANSKOGEN', half: 15, bend: [17, 1] },
  { id: 'g_plataet', name: 'PLATÅET', half: 16, bend: [14, 2] }, { id: 'g_bort', name: 'BORT', half: 15, bend: [19, 1] },
  { id: 'g_chapf', name: 'CHAPF', half: 15, bend: [18, 2] }, { id: 'g_milchbach', name: 'GRINDELWALD', half: 14.5, bend: [14, 1] },
  { id: 'g_milchbach', name: 'GRINDELWALD', half: 15, bend: [4, 1] }];
const GW_SIGN = [1, 1, 1, -1, -1, -1, 1, -1, 1, -1, 1];   // which way each stretch turns first (+ right): from the compass heading of the OSM line (right ~+12, +49, +52, left -131 in the hairpin stretch, ...)
const gwPart = d => GW_PARTS[clamp(Math.floor(d / 200), 0, GW_PARTS.length - 1)];
function gwHalf(d) {
  const k = Math.max(0, Math.floor(d / 200)), a = gwPart(d).half, t = d - k * 200;
  if (t < 18 && k > 0) return gwPart(d - 200).half + (a - gwPart(d - 200).half) * zss(-18, 18, t);
  if (t > 182) return a + (gwPart(d + 200).half - a) * zss(182, 218, t);
  return a;
}
function gwBend(d) {
  if (d <= 0) return 0;
  const k = Math.floor(d / 200), t = d - k * 200, [A, m] = gwPart(d).bend;
  return A * (GW_SIGN[k] || 1) * Math.sin(Math.PI * t / 200) * Math.sin(Math.PI * m * t / 200);
}
const GW_JUMPS = [{ d: 440, L: 12, H: 2.8, big: true }, { d: 940, L: 12, H: 2.8, big: true }, { d: 1235, L: 12, H: 2.9, big: true }, { d: 1600, L: 14, H: 3.3, big: true }];   // four big kickers: below Bachläger, after Svingene, on the plateau and the signature one above the fall to the Eiger
const GW_CHUTES = [[540, 650, 24], [1290, 1390, 28], [1625, 1795, 60]];   // long steep chutes: [from, to, extra metres of fall]; the last one is the wow fall towards the Eiger
const gwChute = d => GW_CHUTES.reduce((s, [a, b, m]) => s + m * zss(a, b, d), 0);
const gwChuteNear = (d, pad = 14) => gwMode() && GW_CHUTES.some(([a, b]) => d > a - pad && d < b + pad);
const gwCurv = d => (gwBend(d + 8) - 2 * gwBend(d) + gwBend(d - 8)) / 64;   // how hard the way bends here (+ right)
const GW_OPEN = [[40, 1700]];                                              // the hillside falls away on the RIGHT: the view of the Eiger
const gwOpen = d => GW_OPEN.reduce((m, [a, b]) => Math.max(m, zss(a - 16, a + 34, d) * (1 - zss(b - 34, b + 16, d))), 0);
const GW_RELIEF = [0.0,-1.84,-3.68,-3.44,-3.2,-4.52,-5.84,-7.52,-9.19,-10.9,-12.6,-13.32,-14.05,-14.41,-14.78,-15.21,-15.64,-15.47,-15.3,-15.08,-14.86,-14.69,-14.53,-14.78,-15.03,-15.28,-15.53,-15.9,-16.27,-16.76,-17.24,-17.32,-17.38,-16.92,-16.45,-15.96,-15.47,-14.98,-14.47,-13.2,-11.96,-11.53,-11.1,-10.75,-10.41,-9.91,-9.42,-8.93,-8.44,-8.16,-7.87,-7.53,-7.21,-7.7,-8.15,-7.51,-6.88,-6.57,-6.26,-6.22,-6.15,-5.54,-4.91,-3.7,-2.54,-2.5,-2.42,-1.66,-0.92,-0.64,-0.35,-0.01,0.32,0.21,0.13,0.32,0.5,0.4,0.3,0.13,-0.02,-0.13,-0.22,-0.24,-0.25,-0.29,-0.34,-0.47,-0.58,-0.27,0.01,-0.42,-0.8,-0.37,0.05,0.24,0.45,0.85,1.24,1.28,1.34,1.53,1.71,1.64,1.61,2.19,2.75,3.0,3.24,3.26,3.29,3.55,3.76,3.45,3.15,2.99,2.85,2.92,3.1,4.54,5.99,7.58,9.26,12.0,14.73,17.15,19.6,22.31,24.95,26.54,28.14,29.85,31.48,32.24,32.99,33.6,34.18,34.4,34.63,34.95,35.23,35.22,35.19,34.91,34.64,34.57,34.53,34.81,35.08,35.19,35.27,35.11,34.95,34.75,34.52,33.82,33.06,31.62,30.18,28.74,27.32,26.03,24.77,23.77,22.81,22.08,21.4,21.12,20.82,20.33,19.83,19.19,18.6,18.41,18.19,17.77,17.3,16.48,15.64,14.59,13.61,13.21,12.69,11.19,9.7,8.23,6.79,5.53,4.31,3.44,2.51,1.19,-0.01,-0.32,-0.61,-0.71,-0.76,-0.38,0.07,1.11,0.0];   // every 10 m: how far the real slope (smoothed Open-Meteo heights along the OSM line, 55 % real + 45 % plain) departs from a plain slope of .3
const gwRelief = d => { const f = Math.max(0, Math.min(200, d / 10)), i = Math.min(199, Math.floor(f)); return GW_RELIEF[i] + (GW_RELIEF[i + 1] - GW_RELIEF[i]) * (f - i) + Math.max(0, d - 2000) * -.04 - gwChute(d); };
const GW_BORT = 1440;                                                       // the gondola station at Bort (OSM: 7200 m along the line)
const GW_MASTS = [1520, 1640, 1760, 1880, 2000, 2120];                       // pylons of the gondola beside the way, from Bort down to Grindelwald
const GW_TRAILS = [[90, 10, 1], [250, 12, -1], [420, 12, 1], [620, 12, -1], [790, 12, 1], [950, 10, -1], [1190, 12, 1], [1330, 12, -1], [1490, 10, 1], [1660, 12, -1], [1830, 10, 1]];
/* Niseko – Yotei: the run from the top of the King Gondola down to Hirafu village (Hokkaido), with Mt. Yotei straight ahead the whole way. The line comes from the OpenStreetMap
   piste network (© OpenStreetMap contributors, ODbL: Green course, Konayuki, Kogen, Boyo; 2002 m, 758 -> 311 m, 22 % on average) and the heights from Open-Meteo elevation data;
   1 game metre = 1 real metre. Low to middle: wide, long, with the steepest part in the white birch forest and the powder of Konayuki. */
const niMode = () => FREE && !PICK && LV.id === 'niseko';
const NI_PARTS = [   // ten stretches of 200 m (and one for the run-out) · half = half the width · bend = [size of the turns, half-swings in 200 m]
  { id: 'n_hirafu', name: '', half: 16, bend: [8, 1] }, { id: 'n_green', name: 'GREEN COURSE', half: 16, bend: [13, 2] },
  { id: 'n_birk1', name: 'SHIRAKABA', half: 15, bend: [15, 2] }, { id: 'n_birk2', name: 'SHIRAKABA', half: 14.5, bend: [15, 2] },
  { id: 'n_konayuki', name: 'KONAYUKI', half: 15.5, bend: [16, 2] }, { id: 'n_pudder', name: 'KONAYUKI', half: 16, bend: [12, 2] },
  { id: 'n_boyoso', name: 'BOYOSO', half: 15.5, bend: [14, 2] }, { id: 'n_kogen', name: 'KOGEN', half: 15, bend: [15, 2] },
  { id: 'n_kogen2', name: 'KOGEN', half: 15, bend: [16, 2] }, { id: 'n_boyo', name: 'BOYO', half: 14.5, bend: [12, 2] },
  { id: 'n_boyo', name: 'BOYO', half: 15, bend: [4, 1] }];
const NI_SIGN = [-1, -1, -1, -1, 1, 1, 1, -1, 1, -1, 1];   // which way each stretch turns first (+ right): the compass heading of the OSM line (-13, -6, -12, +19, +2, +12, -12, +15, -18 degrees per stretch)
const niPart = d => NI_PARTS[clamp(Math.floor(d / 200), 0, NI_PARTS.length - 1)];
const NI_NARROWS = [[560, 650], [1230, 1320]], NI_NARROW = 9;   // squeezes in the middle of two of the bends, as on Hoppbakken
function niHalf(d) { const w = niWide(d), k = NI_NARROWS.reduce((m, [a, b]) => Math.max(m, zss(a - 24, a + 8, d) * (1 - zss(b - 8, b + 24, d))), 0); return k ? lerp(w, NI_NARROW, k) : w; }
function niWide(d) {
  const k = Math.max(0, Math.floor(d / 200)), a = niPart(d).half, t = d - k * 200;
  if (t < 18 && k > 0) return niPart(d - 200).half + (a - niPart(d - 200).half) * zss(-18, 18, t);
  if (t > 182) return a + (niPart(d + 200).half - a) * zss(182, 218, t);
  return a;
}
function niBend(d) {
  if (d <= 0) return 0;
  const k = Math.floor(d / 200), t = d - k * 200, [A, m] = niPart(d).bend;
  return A * (NI_SIGN[k] || 1) * Math.sin(Math.PI * t / 200) * Math.sin(Math.PI * m * t / 200);
}
const NI_JUMPS = [{ d: 220, L: 10, H: 2.0 }, { d: 722, L: 11, H: 2.6, big: true }, { d: 1039, L: 9, H: 2.0 }, { d: 1318, L: 11, H: 2.6, big: true }, { d: 1496, L: 12, H: 3.0, big: true }];   // snow kickers: Green course, Shirakaba, Konayuki, Boyoso, and the big one at 1496 that throws you off the edge toward Yotei
const NI_FOREST = d => zss(380, 440, d) * (1 - zss(1160, 1220, d));        // the white birch forest, 400-1200 m
const NI_RELIEF = [0,1.67,3.34,5.01,6.68,8.35,10.07,11.79,13.52,15.24,16.96,18.4,19.84,21.28,22.72,24.16,25.84,27.52,29.2,30.88,32.56,34,35.44,36.88,38.32,39.76,40.98,42.21,43.43,44.66,45.88,47.1,48.33,49.55,50.78,52,52.74,53.49,54.23,54.98,55.72,55.91,56.1,56.3,56.49,56.68,57.11,57.54,57.98,58.41,58.84,58.91,58.98,59.06,59.13,59.2,58.84,58.48,58.12,57.76,57.4,57.62,57.83,58.05,58.26,58.48,58.67,58.86,59.06,59.25,59.44,59.03,58.62,58.22,57.81,57.4,57.3,57.21,57.11,57.02,56.92,57.26,57.59,57.93,58.26,58.6,58.02,57.45,56.87,56.3,55.72,55.77,55.82,55.86,55.91,55.96,55.79,55.62,55.46,55.29,55.12,54.78,54.45,54.11,53.78,53.44,53.1,52.77,52.43,52.1,51.76,51.5,51.23,50.97,50.7,50.44,50.13,49.82,49.5,49.19,48.88,49.02,49.17,49.31,49.46,49.6,50.06,50.51,50.97,51.42,51.88,51.88,51.88,51.88,51.88,51.88,52.46,53.03,53.61,54.18,54.76,55.26,55.77,56.27,56.78,57.28,57.83,58.38,58.94,59.49,60.04,60.4,60.76,61.12,61.48,61.84,62.66,63.47,64.29,65.1,65.92,66.71,67.5,68.3,69.09,69.88,70.36,70.84,71.32,71.8,72.28,72.93,73.58,74.22,74.87,75.52,76.14,76.77,77.39,78.02,78.64,79.1,79.55,80.01,80.46,80.92,81.66,82.41,83.15,83.9,84.64,85.77,86.9,88.02,89.15,90.28,91.59,92.91,94.22,95.54,96.85];   // every 10 m: how far the real slope (smoothed Open-Meteo heights along the OSM line, 60 % real + 40 % plain) departs from a plain slope of .3
const niRelief = d => { const f = Math.max(0, Math.min(200, d / 10)), i = Math.min(199, Math.floor(f)); return .75 * (NI_RELIEF[i] + (NI_RELIEF[i + 1] - NI_RELIEF[i]) * (f - i)) + Math.max(0, d - 2000) * -.04; };
const NI_TOP = 70, NI_END = 2040, NI_BOYOSO = 1200, NI_ONSEN = 1490;   // the gondola stations (OSM: top at 0 m, foot at 2002 m), the restaurant Boyoso (OSM: 1200 m), the onsen (not in OSM: staged)
const NI_MASTS = [230, 390, 550, 710, 870, 1030, 1190, 1350, 1510, 1670, 1830, 1990];   // pylons of the King Gondola, beside the way all the way down
const NI_TRAILS = [[90, 10, 1], [260, 12, -1], [430, 12, 1], [640, 12, -1], [820, 12, 1], [980, 10, -1], [1140, 12, 1], [1330, 12, -1], [1500, 10, 1], [1670, 12, -1], [1840, 10, 1]];
const themeHalf = d => LV.id === 'trollstigen' ? tsHalf(d) : LV.id === 'hoppbakken' ? hoppHalf(d) : LV.id === 'floyen' ? flHalf(d) : LV.id === 'niseko' ? niHalf(d) : LV.id === 'grindelwald' ? gwHalf(d) : LV.id === 'zermatt' ? zmHalf(d) : LV.id === 'dolomittene' ? dlHalf(d) : LV.id === 'lofoten' ? lofHalf(d) : FREE_HALF;
const HOPP_JUMPS = [{ d: 300, L: 9, H: 2.1 }, { d: 518, L: 9, H: 2.2 }, { d: 726, L: 9, H: 2.1 }, { d: 918, L: 9, H: 2.2 }, { d: 1110, L: 9, H: 2.1 }, { d: 1318, L: 12, H: 2.7, final: true }];   // d = metres where the lip is
const HOPP_PARTS = [{ id: 'start', name: '', half: 14 }, { id: 'vidda', name: 'KULENE', half: 12.5 }, { id: 'hopp', name: 'HENGET', half: 14 }, { id: 'skog', name: 'TRANGE SKOGEN', half: 7.6 }, { id: 'hopp', name: 'STORKULEN', half: 13 }, { id: 'slalam', name: 'RENNA', half: 8 }, { id: 'spurt', name: 'SLUTTSPRANGET', half: 14 }];
/* the turns lie between the jumps: the run is straight from well before each take-off until you have landed.
   [from, to (metres), how far it swings, how many swings] */
const HOPP_BENDS = [[24, 262, 11, 3], [374, 480, -11.5, 2], [592, 688, 13, 1], [800, 880, -7.5, 2], [992, 1072, -10, 1], [1184, 1280, 10.5, 2]];
function hoppBend(d) {
  for (const [a, b, A, m] of HOPP_BENDS) if (d > a && d < b) { const u = (d - a) / (b - a); return A * Math.sin(Math.PI * u) * Math.sin(Math.PI * m * u); }   // starts and ends without a kink
  return 0;
}
const HOPP_NARROWS = [[112, 168], [616, 664], [1206, 1258]], HOPP_NARROW = 8.2;   // squeezes in the middle of three of the turns
function hoppHalf(d) {
  const wide = hoppWide(d), k = HOPP_NARROWS.reduce((m, [a, b]) => Math.max(m, zss(a - 24, a + 8, d) * (1 - zss(b - 8, b + 24, d))), 0);
  return k && wide > HOPP_NARROW ? lerp(wide, HOPP_NARROW, k) : wide;
}
function hoppWide(d) {   // widths glide into each other over 36 m
  const n = HOPP_PARTS.length - 1, at = k => HOPP_PARTS[clamp(k, 0, n)].half, k = Math.max(0, Math.floor(d / 200)), a = at(k), t = d - k * 200;
  if (t < 18 && k > 0) return lerp(at(k - 1), a, zss(-18, 18, t));
  if (t > 182) return lerp(a, at(k + 1), zss(182, 218, t));
  return a;
}
const nearJump = (d, before = 22, after = 55) => tsMode() ? TS_JUMPS.some(j => d > j.d - before && d < j.d + after + (j.big ? 18 : 0)) : hoppMode() ? HOPP_JUMPS.some(j => d > j.d - before && d < j.d + after + (j.final ? 20 : 0)) : flMode() ? FL_JUMPS.some(j => d > j.d - before && d < j.d + after * .65) : zmMode() ? ZM_JUMPS.some(j => d > j.d - before && d < j.d + after * .65 + (j.big ? (j.H > 2.9 ? 64 : 24) : 0)) : niMode() ? NI_JUMPS.some(j => d > j.d - before && d < j.d + after * .65 + (j.big ? (j.H > 2.9 ? 64 : 24) : 0)) : gwMode() ? GW_JUMPS.some(j => d > j.d - before && d < j.d + after * .65 + (j.big ? 40 : 0)) : dlMode() && DL_JUMPS.some(j => d > j.d - before && d < j.d + after * .65 + (j.big ? 34 : 0));
// gift trails on this course: [from metres, how many, side]. Only between the jumps, so you never have to choose between a long jump and the gifts.
const HOPP_TRAILS = [[92, 8, 1], [185, 10, -1], [410, 14, 1], [622, 14, -1], [830, 9, 1], [1024, 14, -1], [1214, 16, 1]];
const hoppStands = d => d > 1290 && d < 1448 || HOPP_JUMPS.some(j => d > j.d + 4 && d < j.d + 58);
const lofPart = d => LOF_PARTS[clamp(Math.floor(d / 200), 0, LOF_PARTS.length - 1)];
function lofHalf(d) {   // widths glide into each other over 36 m
  const k = Math.max(0, Math.floor(d / 200)), a = lofPart(d).half, t = d - k * 200;
  if (t < 18 && k > 0) return lofPart(d - 200).half + (a - lofPart(d - 200).half) * zss(-18, 18, t);
  if (t > 182) return a + (lofPart(d + 200).half - a) * zss(182, 218, t);
  return a;
}
function lofBend(d) {   // the track itself winds; the envelope leaves it straight and level where two stretches meet
  if (d <= 0) return 0;
  const k = Math.floor(d / 200), t = d - k * 200, [A, m] = lofPart(d).bend;
  return A * (k % 2 ? -1 : 1) * Math.sin(Math.PI * t / 200) * Math.sin(Math.PI * m * t / 200);
}
/* banked turns, like a bob run: the outside of every turn rises into a wall that you can ride up */
const LOF_BANK = { from: .22, rise: .062, full: .016 };
function lofTurn(z) { return (cx(z - 4) - 2 * cx(z) + cx(z + 4)) / 16; }          // > 0: the track is turning towards +u
function lofBerm(u, z) {
  const k = lofTurn(z), sharp = Math.min(1, Math.abs(k) / LOF_BANK.full);
  if (sharp < .02) return 0;
  const hw = lofHalf(-z), out = Math.min(-Math.sign(k) * u, hw + 2.5) - hw * LOF_BANK.from;   // towards the outside of the turn
  return out > 0 ? out * out * LOF_BANK.rise * sharp : 0;
}
const SKERRIES = [[446, 3.2], [496, -3.4], [546, 2.8]];   // [metres, sideways]: islands of rock you must pass on one side
function freeLine(z) {
  const base = 7.5 * Math.sin(z * .041) + 3 * Math.sin(z * .097 + 1.4);
  if (hoppMode()) return base * clamp((hoppHalf(-z) - 3.6) / 11.4, 0, 1);
  if (flMode()) return base * .8 * clamp((flHalf(-z) - 3.6) / 11.4, 0, 1);
  if (zmMode()) return base * .8 * clamp((zmHalf(-z) - 3.6) / 11.4, 0, 1);
  if (niMode()) return base * .8 * clamp((niHalf(-z) - 3.6) / 11.4, 0, 1);
  if (gwMode()) return base * .8 * clamp((gwHalf(-z) - 3.6) / 11.4, 0, 1);
  if (dlMode()) return base * .8 * clamp((dlHalf(-z) - 3.6) / 11.4, 0, 1);
  if (tsMode()) return Math.sin(z * .045) * 1.2 + clamp(tsTurn(-z) * 40, -2.4, 2.4);   // near the middle of the road, a little to the inside in the bends
  if (!lofMode()) return base;
  const d = -z, own = base * clamp((lofHalf(d) - 3.6) / 11.4, 0, 1);
  const w = zss(408, 436, d) * (1 - zss(560, 590, d));                       // among the skerries the line swings round each one
  return own + (-7.4 * Math.cos((d - 446) / 50 * Math.PI) - own) * w;
}   // the open way through the forest: gates and jumps sit on it
let PICK = false;   // choosing a player: the riders sled down the hill while you look at them
let RACE = false;   // «Kappløp»: the free run with a finish line and three others to beat
let RACE_LEN = 1600;
const COURSE0 = { len: 1600, parts: null, bumps: 1, mounds: 1, drop: [50, 17], ai: 0, mood: null, n: 0 };
let CFG = COURSE0;   // the course being ridden: the standard one, or a day from the calendar
const RACE_SEED = { park: 241201, tirol: 241202, lofoten: 241203, hoppbakken: 241204, floyen: 241205, trollstigen: 241206, zermatt: 241207, niseko: 241218, grindelwald: 241217, dolomittene: 241210 };
const STRETCH = [   // free run and race: one every 200 m, each ending in a drop
  { id: 'start', name: '' }, { id: 'skog', name: 'SKOGEN' }, { id: 'hopp', name: 'HOPPLØYPA' }, { id: 'vidda', name: 'VIDDA' }, { id: 'slalam', name: 'SLALÅM' }];
const stretchAt = d => { if (lofMode()) return lofPart(d);
  if (flMode()) return flPart(d);
  if (zmMode()) return zmPart(d);
  if (niMode()) return niPart(d);
  if (gwMode()) return gwPart(d);
  if (dlMode()) return dlPart(d);
  if (tsMode()) return tsPart(d);
  if (hoppMode()) return HOPP_PARTS[clamp(Math.floor(d / 200), 0, HOPP_PARTS.length - 1)];
  const k = Math.max(0, Math.floor(d / 200)); if (k === 0) return STRETCH[0];
  return CFG.parts ? STRETCH.find(s => s.id === CFG.parts[(k - 1) % CFG.parts.length]) : STRETCH[1 + (k - 1) % 4]; };
let FREE = false;   // «Fri kjøring» (test): free steering on an open run, with no chase, thieves or set pieces
// Narrow, steep, winding gorge sections ("juv") every ~650 m
const ZONE = { P: 650, S: 300, L: 240, drop: 36, wig: 5.5 };
function zss(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
function zoneW(z) { if (FREE) return 0; const d = -z, t = d - Math.floor(d / ZONE.P) * ZONE.P; return zss(ZONE.S, ZONE.S + 45, t) * (1 - zss(ZONE.S + ZONE.L - 45, ZONE.S + ZONE.L, t)); }
function zoneK(z) { return 1 - .5 * zoneW(z); }                              // path width factor (1 = normal, .5 = gorge)
function zoneDrop(z) { if (FREE) return 0; const d = -z, n = Math.floor(d / ZONE.P), t = d - n * ZONE.P; return ZONE.drop * (n + zss(ZONE.S, ZONE.S + ZONE.L, t)); }
/* ---- Spectacle stretches ("spektakel"): halfpipe, loop, and a long jump over a frozen creek with a bridge ----
   One per 650 m period, always outside the gorges. Placed from the run seed alone, so the terrain, the course
   generator, the game and the headless simulator agree on where they are and what they look like. */
const SPX = {
  every: 650, at: 40, first: 110,            // period n (n >= 1) starts at 650n + 40 m; slot 0 (always a halfpipe) at 110 m
  need: 4.0,                                 // m/s above the planned speed you need for the loop and the long jump
  padBoost: 3.5, padDecay: 1.2, padMax: 7,   // speed arrows: +3.5 m/s at once and on the target speed, fading 1.2 m/s per s
  hp: { len: 150, ramp: 22, laneW: 3.2, k: .35, flat: 1.0, lip: 5.4, airV: 12 },
  loop: { lead: 120, R: 6.5, Lz: 16, W: 9, shift: 70, exit: 30 },
  bob: { len: 200, ramp: 20, per: 90, A: 7, laneW: 3.0, k: .3, flat: 1.0, lip: 5.0, tilt: 22 },   // ice channel with four banked turns
  hopp: { lead: 110, kick: 6.2, kickH: 1.3, kickV: .42, span: 34, G: 16, depth: 4.2, bank: 3, bridgeW: 1.25, margin: 2, after: 25 },
};
const SP = { on: false, seed: 0, lv: 'park', cache: new Map() }, SPCACHE = new Map();
function spReset(seed, lvId) { SP.on = seed != null; SP.seed = seed || 0; SP.lv = lvId; SP.cache = new Map(); }
function spJumpLen(v, kv = SPX.hopp.kickV) { const J = SPX.hopp, vh = v * kv; return v * (vh + Math.sqrt(vh * vh + 2 * J.G * J.kickH)) / J.G; }
function spMake(seed, lvId, n) {
  const lv = LEVELS[lvId]; let type, d0;
  if (n === 0) { type = 'halfpipe'; d0 = SPX.first; }
  else {
    const r = mulberry32(hash2(seed, 9001 + Math.floor((n - 1) / 4))), order = ['loop', 'hopp', 'halfpipe', 'bob'];
    for (let i = 3; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    type = order[(n - 1) % 4]; d0 = SPX.every * n + SPX.at;
  }
  const rng = mulberry32(hash2(seed, 4242 + n)), s = { n, type, d0, pads: [], coins: [], rows: [], id: 'spektakel-' + type };
  if (type === 'halfpipe') {
    const H = SPX.hp; s.b0 = d0; s.b1 = d0 + H.len; s.lo = d0; s.hi = s.b1;
    for (const [o, ch] of [[36, 'S'], [63, 'L'], [90, 'S'], [117, 'L']]) s.rows.push({ d: d0 + o, cells: ['.', ch, '.'] });
    let side = rng() < .5 ? -1 : 1;
    for (let a = 20; a < 135; a += 28, side = -side) for (let x = 0; x < 22; x += 4) s.coins.push({ d: d0 + a + x, lane: side, h: 0 });
    for (const a of [50, 106]) {   // the airborne gifts sit on the same wall as the line there and replace it, so one good rider can take every gift
      rng();   // this used to pick the wall: still drawn, so the rest of the course stays the same
      const under = s.coins.filter(q => Math.abs(q.d - d0 - a) <= 5), sd = under[0].lane;
      for (const q of under) s.coins.splice(s.coins.indexOf(q), 1);
      for (let x = -4; x <= 4; x += 2) s.coins.push({ d: d0 + a + x, lane: sd, h: 2.6 - x * x * .05 });
    }
  } else if (type === 'bob') {
    const B = SPX.bob; s.b0 = d0; s.b1 = d0 + B.len; s.lo = d0; s.hi = s.b1;
    for (let i = 0; i < 4; i++) {                    // each turn: a snowman low on the inside, speed arrow and gifts high on the outside
      const ap = d0 + B.per / 4 + i * B.per / 2, c = spBobCurv(ap, s), inner = c > 0 ? 1 : -1;
      s.rows.push({ d: ap, cells: [-1, 0, 1].map(l => l === inner ? 'S' : '.') });
      s.pads.push({ d: ap - 9, lane: -inner });
      for (let x = -14; x <= 12; x += 4) if (x !== -8) s.coins.push({ d: ap + x, lane: -inner, h: 0 });
    }
    s.padFrom = s.pads[0].d; s.padEnd = s.pads[3].d;
  } else if (type === 'loop') {
    const L = SPX.loop; s.dL = d0 + L.lead; s.dE = s.dL + L.Lz; s.b0 = d0; s.b1 = s.dE + L.exit; s.lo = s.dL - L.shift; s.hi = s.dE + L.shift;
    s.gate = s.dL; s.need = PHYS.speedAt(s.dL, 0, lv) + SPX.need; s.padFrom = s.dL - 98; s.padEnd = s.dL;
    let last = 9; for (const back of [98, 64, 30]) { let e; do e = Math.floor(rng() * 3) - 1; while (e === last); last = e; for (const q of [-1, 0, 1]) if (q !== e) s.pads.push({ d: s.dL - back, lane: q }); s.rows.push({ d: s.dL - back, cells: [-1, 0, 1].map(q => q === e ? 'S' : '.') }); }
    s.gifts = []; let l = 0; for (let k = 1; k < 18; k++) { if (k % 6 === 0) l = Math.floor(rng() * 3) - 1; s.gifts.push({ f: k / 18, lane: l }); }
  } else {
    const J = SPX.hopp; s.dLip = d0 + J.lead; s.gate = s.dLip; s.need = PHYS.speedAt(s.dLip, 0, lv) + SPX.need; s.padFrom = s.dLip - 95; s.padEnd = s.dLip;
    { let a = .02, b = 2; for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (spJumpLen(s.need, m) >= J.span) b = m; else a = m; } s.kv = b; }   // take-off steepness so the needed speed carries you J.span m, at any speed
    s.c0 = s.dLip + .3; s.c1 = s.dLip + J.span - J.margin + .35 * J.bank; s.safe = s.c1 - .35 * J.bank;
    let a = 5, b = s.need; for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (spJumpLen(m, s.kv) >= s.safe - s.dLip) b = m; else a = m; } s.vClear = b;
    s.b0 = d0; s.b1 = s.c1 + J.after; s.lo = s.dLip - J.kick - 1; s.hi = s.c1 + 1;
    const side = rng() < .5 ? -1 : 1; [95, 66, 37].forEach((bk, i) => s.pads.push({ d: s.dLip - bk, lane: i === 1 ? -side : side }));
    for (const sd of [side]) for (let x = 3; x < s.safe - s.dLip; x += 3.2) {   /* one string of gifts, on the side of the last arrow */ const t = x / s.need; s.coins.push({ d: s.dLip + x, lane: sd, hp: J.kickH + s.need * s.kv * t - J.G * t * t / 2 }); }
  }
  const pl = rng() < .5 ? -1 : 1; s.picks = [{ d: s.b1 - 12, lane: pl, type: 'ammo' }, { d: s.b1 - 8, lane: pl, type: 'gift' }];   // one after the other in the same lane: both can be taken
  return s;
}
function spSlotS(seed, lvId, n) { const k = seed + ':' + lvId + ':' + n; let s = SPCACHE.get(k); if (!s) { if (SPCACHE.size > 5000) SPCACHE.clear(); SPCACHE.set(k, s = spMake(seed, lvId, n)); } return s; }
function spSlotG(n) { let s = SP.cache.get(n); if (!s) SP.cache.set(n, s = spMake(SP.seed, SP.lv, n)); return s; }
function spSlotAt(d) { if (!SP.on || d < 0) return null; const s = spSlotG(Math.floor(d / SPX.every)); return d >= s.lo && d <= s.hi ? s : null; }
function spNext(seed, lvId, d) { const n = Math.max(0, Math.floor(d / SPX.every)), s = spSlotS(seed, lvId, n); return d < s.b1 ? s : spSlotS(seed, lvId, n + 1); }
function spBobOff(d, s) { const B = SPX.bob; if (d < s.lo || d > s.hi) return 0; return B.A * zss(s.lo, s.lo + B.ramp, d) * (1 - zss(s.hi - B.ramp, s.hi, d)) * Math.sin(2 * Math.PI * (d - s.lo) / B.per); }
function spBobCurv(d, s) { return spBobOff(d + 1, s) - 2 * spBobOff(d, s) + spBobOff(d - 1, s); }   // > 0: the track bends towards +u
function spShift(z) {                    // the loop: the path slides sideways so the way in and the way out pass each other; the bob run: S-bends
  const d = -z, s = spSlotAt(d); if (!s) return 0;
  if (s.type === 'bob') return spBobOff(d, s);
  if (s.type !== 'loop') return 0;
  const L = SPX.loop, h = L.W / 2;
  if (d < s.dL) return -h * zss(s.lo, s.dL, d);
  if (d < s.dE) return -h + L.W * zss(s.dL, s.dE, d);
  return h * (1 - zss(s.dE, s.hi, d));
}
// from the first arrow to the gate the boost does not fade, so every arrow counts the same and the gauge never lies
function spHold(s, d) { return !!s && s.gate !== undefined && d >= s.padFrom - 2 && d < s.gate + 1; }
function spHpW(d, s) { const H = SPX.hp; return zss(s.lo, s.lo + H.ramp, d) * (1 - zss(s.hi - H.ramp, s.hi, d)); }
// extra height of the ground. terr: the snow surface (the bridge is not part of it); otherwise what you ride on
function spH(u, z, terr) {
  const d = -z, s = spSlotAt(d); if (!s) return 0;
  if (s.type === 'halfpipe') { const H = SPX.hp, w = spHpW(d, s); if (w <= 0) return 0; const a = Math.min(Math.max(0, Math.abs(u) - H.flat), H.lip - H.flat); return w * H.k * a * a; }
  if (s.type === 'bob') {                  // ice channel; in a turn the outside wall is banked up
    const B = SPX.bob, w = zss(s.lo, s.lo + B.ramp, d) * (1 - zss(s.hi - B.ramp, s.hi, d)); if (w <= 0) return 0;
    const a = Math.min(Math.max(0, Math.abs(u) - B.flat), B.lip - B.flat), uc = clamp(u, -B.lip, B.lip);
    return w * (B.k * a * a + Math.max(0, -B.tilt * spBobCurv(d, s) * uc));
  }
  if (s.type === 'hopp') {
    const J = SPX.hopp;
    if (d > s.dLip - J.kick && d <= s.dLip) { const x = (d - (s.dLip - J.kick)) / J.kick; return J.kickH * x * x * zss(1.3, 1.9, Math.abs(u)); }
    if (d > s.c0 && d < s.c1) { if (!terr && Math.abs(u) < J.bridgeW) return 0; return -J.depth * Math.min(zss(s.c0, s.c0 + J.bank, d), 1 - zss(s.c1 - J.bank, s.c1, d)); }
  }
  return 0;
}
function spBobIce(u, z) { const s = spSlotAt(-z); if (!s || s.type !== 'bob') return 0; const B = SPX.bob, d = -z; return .55 * zss(s.lo, s.lo + B.ramp, d) * (1 - zss(s.hi - B.ramp, s.hi, d)) * (1 - zss(B.lip, B.lip + 1.5, Math.abs(u))); }
function spLaneW(z) { const s = spSlotAt(-z); if (!s) return 0; if (s.type === 'halfpipe') return spHpW(-z, s) * (SPX.hp.laneW - 2.55); if (s.type === 'bob') { const B = SPX.bob, d = -z; return zss(s.lo, s.lo + B.ramp, d) * (1 - zss(s.hi - B.ramp, s.hi, d)) * (B.laneW - 2.55); } return 0; }
const PICK_HALF = 5.6;   // choosing a player: a narrow run, so trees, fences and lamps rush past close by
const halfW = z => FREE ? (PICK ? PICK_HALF : themeHalf(-z)) : PATH_HALF * zoneK(z), latMax = z => FREE ? themeHalf(-z) - .5 : LAT_MAX * zoneK(z) - .05 * (1 - zoneK(z));
// Subway-style lanes: three fixed tracks, a little tighter in the gorges
const laneW = z => 2.55 - .65 * zoneW(z) + spLaneW(z), laneU = (l, z) => l * laneW(z);
const CTRL = { lanes: !FEATURES.freeSteer || (() => { try { const v = localStorage.getItem('sj_lanes'); return v == null ? true : v === '1'; } catch (e) { return true; } })() };
const LEVELS = {
  park: { id: 'park', eyebrow: 'En juleaften i parken', path: { a: [11, 5, 1.6], s: .26, b: 1.8, k: .03 }, speed: { title: 17, base: 19, ramp: .0055, cap: 17 }, bestKey: 'sj_best', glow: 0xb86a3c, bdScale: 1, bdY: -22 },
  tirol: { id: 'tirol', eyebrow: 'Julenatt i Alpene', path: { a: [15, 7, 2.4], s: .46, b: 3.4, k: .056 }, speed: { title: 21, base: 23, ramp: .0060, cap: 13 }, bestKey: 'sj_best_tirol', glow: 0x34477e, bdScale: 2.75, bdY: -175, bdDist: 1320 },
  // trial theme, ridden as a race of its own (not in the chase): sea on the left, mountain on the right
  trollstigen: { id: 'trollstigen', theme: true, eyebrow: 'De elleve svingene', path: { a: [0, 0, 0], s: .34, b: 1.6, k: .034 }, speed: { title: 18, base: 22, ramp: .006, cap: 15 }, bestKey: 'sj_best_trollstigen', glow: 0xffbc6c, bdScale: 1, bdY: -22 },
  zermatt: { id: 'zermatt', theme: true, eyebrow: 'Matterhorn i alpeglød', path: { a: [8, 3, 1], s: .5, b: 1.6, k: .034 }, speed: { title: 21, base: 26, ramp: .0045, cap: 8 }, bestKey: 'sj_best_zermatt', glow: 0xe0a070, bdScale: 1, bdY: -22 },
  dolomittene: { id: 'dolomittene', theme: true, eyebrow: 'Tre Cime i solnedgang', path: { a: [8, 3, 1], s: .48, b: 1.6, k: .046 }, speed: { title: 22, base: 23, ramp: .006, cap: 6 }, bestKey: 'sj_best_dolomittene', glow: 0xff9a5a, bdScale: 1, bdY: -22 },
  niseko: { id: 'niseko', theme: true, eyebrow: 'Yotei i blåtimen', path: { a: [7, 3, 1], s: .5, b: 1.4, k: .03 }, speed: { title: 21, base: 24, ramp: .0045, cap: 8 }, bestKey: 'sj_best_niseko', glow: 0xffa060, bdScale: 1, bdY: -22 },
  grindelwald: { id: 'grindelwald', theme: true, eyebrow: 'Eiger i gullskinn', path: { a: [7, 3, 1], s: .52, b: 1.8, k: .03 }, speed: { title: 18, base: 23, ramp: .0075, cap: 6 }, bestKey: 'sj_best_grindelwald', glow: 0xf0b070, bdScale: 1, bdY: -22 },
  floyen: { id: 'floyen', theme: true, eyebrow: 'Jul over Bergen', path: { a: [9, 4, 1.2], s: .32, b: 1.8, k: .034 }, speed: { title: 18, base: 21, ramp: .0056, cap: 15 }, bestKey: 'sj_best_floyen', glow: 0xc88a4a, bdScale: 1, bdY: -22 },
  hoppbakken: { id: 'hoppbakken', theme: true, eyebrow: 'Hopprenn i flomlys', path: { a: [10, 4, 1.2], s: .45, b: 2.1, k: .034 }, speed: { title: 19, base: 23, ramp: .006, cap: 15 }, bestKey: 'sj_best_hoppbakken', glow: 0xc8823a, bdScale: 1, bdY: -22 },
  lofoten: { id: 'lofoten', theme: true, eyebrow: 'Vinternatt i Lofoten', path: { a: [12, 5, 1.4], s: .22, b: 1.5, k: .042 }, speed: { title: 17, base: 20, ramp: .0055, cap: 16 }, bestKey: 'sj_best_lofoten', glow: 0x2e8a78, bdScale: 2.6, bdY: -150, bdDist: 1320 },
};
let LV = LEVELS.park, PP = LV.path;
const SEA = 6.4;                         // metres from the run down to the water
const isLofoten = () => LV.id === 'lofoten';
let PICK_BEND = 1;   // choosing a player with reduced motion: the run is almost straight, so the view does not swing
const cx = z => PICK_BEND * (PP.a[0] * Math.sin(z * 0.0105) + PP.a[1] * Math.sin(z * 0.026 + 1.3) + PP.a[2] * Math.sin(z * 0.061 + 0.5)) + (LV && FREE && !PICK ? (LV.id === 'lofoten' ? lofBend(-z) : LV.id === 'floyen' ? flBend(-z) : LV.id === 'zermatt' ? zmBend(-z) : LV.id === 'niseko' ? niBend(-z) : LV.id === 'grindelwald' ? gwBend(-z) : LV.id === 'dolomittene' ? dlBend(-z) : LV.id === 'hoppbakken' ? hoppBend(-z) : 0) : 0) + zoneW(z) * ZONE.wig * Math.sin(z * 0.064) + spShift(z);
const HENG = { every: 200, lip: 118, len: 50, drop: 17, speed: 7 };   // free run and race: the hill falls away under you
const hasDrop = d => !HENG.only || HENG.only.includes(Math.floor(d / HENG.every));   // null: one in every stretch
function freeDrop(z) { const d = -z; if (d <= 0) return 0; const n = Math.floor(d / HENG.every), t = d - n * HENG.every;
  const before = HENG.only ? HENG.only.filter(k => k < n).length : n;
  return HENG.drop * (before + (!HENG.only || HENG.only.includes(n) ? sstep(HENG.lip, HENG.lip + HENG.len, t) : 0)); }
const nearHeng = d => { if (gwChuteNear(d)) return true; if (!hasDrop(d)) return false; const t = ((d % HENG.every) + HENG.every) % HENG.every; return t > HENG.lip - 14 && t < HENG.lip + HENG.len + 14; };
const onFace = d => { const t = d % HENG.every; return d > 0 && (gwChuteNear(d, -12) || hasDrop(d)) && t > HENG.lip + 6 && t < HENG.lip + HENG.len - 4; };   // lip, face and landing: nothing to crash into here
const cy = z => z * PP.s + PP.b * Math.sin(z * 0.017) - (FREE ? freeDrop(z) : zoneDrop(z)) + (LV.id === 'zermatt' && FREE && !PICK ? zmRelief(-z) : LV.id === 'niseko' && FREE && !PICK ? niRelief(-z) : LV.id === 'grindelwald' && FREE && !PICK ? gwRelief(-z) : LV.id === 'dolomittene' && FREE && !PICK ? dlRelief(-z) : 0);   // Zermatt: the real steep and flat parts
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const vfac = z => LV.id === 'tirol' ? sstep(.62, .86, .5 + .5 * Math.sin(z * .0042 + 1.7)) : 0;   // 1 = village shelf
/* free run and race: rolling ground and snow heaps. Part of the ground itself, so everything stands and rides on it. */
let bumpJump = 0;   // set by freeBumps: the part of the ground that can throw you into the air
function freeBumps(u, z) {
  bumpJump = 0;
  const au = Math.abs(u); if (PICK || au > FREE_HALF + 3) return 0;      // smooth under the riders while you choose
  const hw_ = themeHalf(-z), edge = 1 - sstep(hw_, hw_ + 3, au), d = -z;
  let fade = edge * sstep(18, 40, d) * (RACE ? sstep(5, 16, Math.max(RACE_LEN - d, d - RACE_LEN - FINISH.flat, 0)) : 1);   // flat at the start, over the finish line and where everyone stops
  if (hoppMode()) for (const j of HOPP_JUMPS) fade *= 1 - sstep(j.d - 36, j.d - 20, d) * (1 - sstep(j.d + 56, j.d + 72, d));   // smooth in front of every jump and where you land
  if (flMode()) fade *= zss(14, 24, Math.abs(d - FL_BRIDGE));
  if (dlMode()) fade *= 1 - .6 * dlChute(d);   // smooth ground between the rock walls
  if (zmMode()) fade *= 1 - .6 * zmLake(d);   // the ground by the frozen lake is smooth   // the bridge deck is smooth
  if (tsMode()) { fade *= zss(16, 30, Math.abs(d - TS_BRIDGE)); for (const j of TS_JUMPS) fade *= 1 - zss(j.d - 45, j.d - 28, d) * (1 - zss(j.d + 75, j.d + 95, d)); }   // smooth ground before and after each jump
  if (fade <= 0) return 0;
  let h = .32 * CFG.bumps * Math.sin(z * .23 + u * .12) * Math.sin(z * .061 - u * .17 + 1);                // long rolls
  const k0 = Math.floor(d / 20);
  let j = 0;
  for (let k = k0 - 1; k <= k0 + 1; k++) for (let n = 0; n < 2; n++) {                          // two heaps every 11 m, one of them often on the open line
    const a = k * 3.7 + n * 19.3 + (runSalt % 997) * .13, hz = (k + .5 + (hash(a, 1.3) - .5) * .7) * 20, hz_ = hz % 40;
    const line = freeLine(-hz), hu = n ? (hash(a, 4.1) - .5) * 2 * (FREE_HALF - 2.5) : clamp(line + (hash(a, 6.7) - .5) * 7, -FREE_HALF + 2.5, FREE_HALF - 2.5);
    if (hz_ > 13 && hz_ < 34 && Math.abs(hu - line) < 5.5) continue;                           // keep clear of where the ramps stand
    const r = 3.3 + hash(a, 2.2) * 1.4, q = Math.hypot((u - hu) / (r * 1.25), (d - hz) / r);
    if (q < 1) { const c = Math.cos(q * Math.PI / 2), kick = hash(a, 12.1) < .15, v = (kick ? .95 : .35 + hash(a, 8.8) * .35) * c * c * CFG.bumps; h += v; if (kick) j += v; }
  }
  const b0 = Math.floor(d / 80);
  for (let k = b0 - 1; k <= b0 + 1; k++) {                                                       // a really big mound every 80 m
    const a = k * 11.9 + (runSalt % 991) * .17, hz = k * 80 + 52 + (hash(a, 5.5) - .5) * 16;
    if (hz < 60 || nearHeng(hz) || nearHeng(hz - 10) || nearHeng(hz + 10)) continue;
    const hu = clamp(freeLine(-hz) + (hash(a, 3.3) - .5) * 14, -FREE_HALF + 5, FREE_HALF - 5);
    const q = Math.hypot((u - hu) / (7 + hash(a, 7.7) * 2), (d - hz) / (10 + hash(a, 9.9) * 2.5));
    if (q < 1) { const c = Math.cos(q * Math.PI / 2), v = (1.2 + hash(a, 4.4) * .6) * c * c * CFG.mounds; h += v; j += v; }
  }
  bumpJump = j * fade;
  return h * fade;
}
const bank = (u, z) => bankBase(u, z) + (FREE ? freeBumps(u, z) : 0);
const bankBase = (u, z) => {
  if (PICK) return Math.max(0, Math.abs(u) - 7) * .1;   // an open, gentle slope behind the riders
  const zw = zoneW(z), ph = FREE ? halfW(z) : PATH_HALF * (1 - .5 * zw);
  if (isLofoten()) {
    const a = Math.abs(u) - ph, wall = lofMode() ? lofBerm(u, z) : 0; if (a <= 0) return wall;
    if (u < 0) return wall * (1 - sstep(1.5, 5, a)) - (SEA + 2.4) * sstep(2.6, 8.5, a) - Math.max(0, a - 8) * .05;
    return wall + (a * a * PP.k + a * .28) * 1.15;
  }
  if (tsMode()) {
    const a = Math.abs(u) - ph, d = -z; if (a <= 0) return 0;
    const k_ = tsTurn(d), inside = k_ * Math.sign(u) > 0 ? clamp(Math.abs(k_) * 36, 0, 1) : 0;   // on the inside of a bend there is no cliff: it would be pressed into a wall
    const w = tsWall(d) * Math.sign(u) * (1 - inside), rise = Math.max(0, w), fall = Math.max(0, -w);
    const berm = .22 * zss(0, .8, a) * (1 - zss(1.5, 2.8, a));   // the foot of the ploughed bank; the bank itself is built along the road
    let h = berm - clamp(a - 2.6, 0, 40) * .3;
    h = lerp(h, berm + clamp(a - 2.4, 0, 9.6) * .03 + clamp(a - 12, 0, 8) * 1.5 - clamp(a - 21, 0, 30) * 1.5, rise);   // flat behind the cliff, then up, then away again
    h = lerp(h, berm - clamp(a - 2, 0, 40) * .66, fall);
    const out = k_ * Math.sign(u) < 0 ? Math.min(6, a + ph - ph * .6) : 0;                                           // the outside of a bend: a banked wall that you can ride up, like a bob run
    if (out > 0 && Math.abs(k_) > .008) h += Math.min(3.4, Math.pow(Math.max(0, a + 3.2), 1.55) * .24) * clamp(Math.abs(k_) * 34, 0, 1);
    const gully = (1 - zss(15, 24, Math.abs(d - TS_BRIDGE))) * zss(.1, 1.1, a);
    return lerp(h, -17, gully);
  }
  if (dlMode()) {
    const a = Math.abs(u) - ph, d = -z; if (a <= 0) return 0;
    let h = (a * a * PP.k + a * .12) * (1 - .75 * (1 - zss(110, 160, d))) * (1 - .6 * zss(1700, 1780, d));   // a flat terrace at the start, flat ground at the huts
    { const c = (dlBend(d - 9) - 2 * dlBend(d) + dlBend(d + 9)) / 81, o = u < 0 ? c : -c; if (o > 0) h += Math.min(o / .004, 1.6) * (.8 + Math.min(a, 5) * .4); }   // the outer edge of a bend is banked
    { const k = dlChute(d); if (k > 0) h += k * Math.min(a, 1.7) * 5.2; }                                      // vertical rock walls in the narrow passes
    if (u < 0) { const k = dlOpen(d); if (k > 0) h = lerp(h, a < 2.4 ? a * .1 : .24 - (a - 2.4) * .62, k); }  // the hillside falls away: the view of the towers
    return h;
  }
  if (niMode()) {
    const a = Math.abs(u) - ph, d = -z; if (a <= 0) return 0;
    let h = (a * a * PP.k + a * .12) * (1 + .5 * NI_FOREST(d)) * (1 - .55 * zss(1760, 1820, d)) * (1 - .75 * (1 - zss(110, 160, d)));
    { const c = (niBend(d - 9) - 2 * niBend(d) + niBend(d + 9)) / 81, o = u < 0 ? c : -c; if (o > 0) h += Math.min(o / .004, 1.6) * (.8 + Math.min(a, 5) * .4); }   // the outer edge of a bend is banked: a wall you can ride up
    return h;   // deep powder banks in the birch forest, flat streets in the village, a flat terrace at the start
  }
  if (gwMode()) {
    const a = Math.abs(u) - ph, d = -z; if (a <= 0) return 0;
    let h = (a * a * PP.k + a * .12) * (1 - .6 * zss(1760, 1820, d)) * (1 - .75 * (1 - zss(110, 160, d)));   // flat streets in the village, a flat terrace at the start
    { const c = gwCurv(d), out = c * Math.sign(u) < 0; if (out) h += Math.min(3.2, Math.pow(a + 1.2, 1.5) * .2) * clamp(Math.abs(c) * 170, 0, 1) * (u > 0 ? 1 - gwOpen(d) : 1); }   // the outside of a bend is banked: a wall you can ride up
    if (u > 0) { const k = gwOpen(d); if (k > 0) h = lerp(h, a < 2.4 ? a * .1 : .24 - (a - 2.4) * .62, k); }   // the hillside falls away on the right: the view of the Eiger
    return h;
  }
  if (zmMode()) {
    const a = Math.abs(u) - ph, d = -z; if (a <= 0) return 0;
    let h = (a * a * PP.k + a * .12) * (1 - .6 * zss(1740, 1800, d)) * (1 - .75 * (1 - zss(110, 160, d)));   // flat streets in town, a flat terrace at the top
    { const c = (zmBend(d - 9) - 2 * zmBend(d) + zmBend(d + 9)) / 81, o = u < 0 ? c : -c; if (o > 0) h += Math.min(o / .004, 1.6) * (.8 + Math.min(a, 5) * .4); }   // the outer edge of a bend is banked: a wall you can ride up
    { const k = zmChute(d); if (k > 0) h += k * Math.min(a, 3.4) * .78 * (u > 0 && d < ZM_RAIL ? .25 : 1); }   // high snow sides in the narrow runs
    if (u > 0 && d < ZM_RAIL && d > 8) h = Math.min(h, 1.1 + Math.max(0, a - 10) * .5);   // a ledge for the rack railway
    if (u < 0) { const k = zmOpen(d), lk = zmLake(d); if (k > 0) h = lerp(h, a < 2.4 ? a * .1 : .24 - (a - 2.4) * .62 * (1 - lk), k); if (lk > 0) h = lerp(h, a * .02, lk * zss(1, 3, a)); }   // the hillside falls away: the view, and the frozen lake lies flat
    return h;
  }
  if (flMode()) {
    const a = Math.abs(u) - ph, d = -z; if (a <= 0) return 0;
    let h = (a * a * PP.k + a * .12) * (1 - .68 * zss(1180, 1240, d));       // flat streets down in town
    { const k = flChute(d); if (k > 0) h += k * Math.min(a, 3.4) * .78 * (u > 0 && d < 430 ? .25 : 1); }   // high snow sides in the narrow runs
    if (u > 0 && d < 430) h = Math.min(h, 1.1 + Math.max(0, a - 10) * .5);  // a ledge for the funicular
    if (u < 0) { const k = flOpen(d); if (k > 0) h = lerp(h, a < 2.4 ? a * .1 : .24 - (a - 2.4) * .62, k); }   // the hillside falls away: the view
    if (u < 0) { const q = zss(1404, 1432, d); if (q > 0) h = lerp(h, a < 5.2 ? 0 : -2.6 * zss(5.2, 5.8, a), q); }   // the quay along the harbour
    const gully = (1 - zss(3.6, 13, Math.abs(d - FL_BRIDGE))) * zss(.2, 3.4, a);
    return lerp(h, -2.5, gully);
  }
  if (LV.id !== 'tirol') { const a = Math.abs(u) - ph; return a > 0 ? (a * a * PP.k + a * 0.12) * (1 + 2.6 * zw) : 0; }
  const au = Math.abs(u), a = au - ph - .6; if (a <= 0) return 0;
  const drop = -62 * (1 - Math.exp(-a / (26 - 14 * zw))) - a * .1;
  const v = vfac(z); if (v <= 0) return drop;
  const e = Math.max(0, au - 26 - FW()), shelf = Math.min(a, 26 - PATH_HALF - .6) * .05 - (62 * (1 - Math.exp(-e / 22)) + e * .1);
  return drop + (shelf - drop) * v;
};
const gY = (u, z) => cy(z) + bank(u, z) + spH(u, z, false);   // what you ride on (a bridge counts)
const gYT = (u, z) => cy(z) + bank(u, z) + spH(u, z, true);   // the snow surface
const wallRoll = (u, z) => Math.atan((spH(u + .15, z, false) - spH(u - .15, z, false)) / .3);   // how far the ground tips you sideways (halfpipe wall, banked ice)
const sideRoll = (u, z) => clamp(Math.atan((gY(u + .4, z) - gY(u - .4, z)) / .8) + (lofMode() ? Math.atan((lofBerm(u + .4, z) - lofBerm(u - .4, z)) / .8) * .85 : 0), -.6, .6);   // the whole surface under the runners: side slope, bumps, berms, halfpipe wall
const leanOnWall = (o, u, z, air, dt) => o.wall = damp(o.wall || 0, air ? 0 : sideRoll(u, z), 6, dt);   // the others (rivals, thieves, keeper) lie flat on the ground across as well as along, same easing as the player
const wpos = (u, z, h = 0, out = new THREE.Vector3()) => out.set(cx(z) + u, gY(u, z) + h, z);
const pathYaw = z => Math.atan2(-(cx(z - 1) - cx(z + 1)) / 2, 1);
const pathPitch = z => Math.atan2((cy(z - 1) - cy(z + 1)) / 2, 1);
function placeOnPath(o, u, z, h = 0, yawAdd = 0, pitchAdd = 0) {
  wpos(u, z, h, o.position);
  o.rotation.set(pathPitch(z) + pitchAdd, pathYaw(z) + yawAdd, 0, 'YXZ');
}
function hash(x, y) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }

/* ================================================================
   Renderer / scene
================================================================ */
/* SnowFX Extreme (snowfx/*.js): the graphics engine. null = files missing or it failed to start -> the old renderer runs alone. */
let GFX = null;
const canvas = $('c');
const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !window.SNOWFX, powerPreference: 'high-performance', stencil: false });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
canvas.addEventListener('webglcontextlost', e => e.preventDefault());
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.88;
let DPR = Math.min(devicePixelRatio || 1, isTouch ? 1.6 : 1.75);
renderer.setPixelRatio(DPR);

const scene = new THREE.Scene();
const FOG = new THREE.Color(0x1b2550);
scene.fog = new THREE.Fog(FOG, 30, 195);
scene.background = FOG.clone();
const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 1700);
camera.rotation.order = 'YXZ';

const hemiL = new THREE.HemisphereLight(0x5068b0, 0x0e1430, 0.55); scene.add(hemiL);
const moon = new THREE.DirectionalLight(0xa8bfff, 0.72);
moon.castShadow = true;
{ const sm = isTouch ? 1024 : 2048; moon.shadow.mapSize.set(sm, sm);
  const sc = moon.shadow.camera; sc.left = -22; sc.right = 22; sc.top = 26; sc.bottom = -18; sc.near = 1; sc.far = 110;
  moon.shadow.bias = -0.0006; moon.shadow.normalBias = 0.05; }
const MOON_OFF = new THREE.Vector3(-16, 34, -30);
scene.add(moon); scene.add(moon.target);
const NLAMP = 5;
const lampLights = [];
for (let i = 0; i < NLAMP; i++) { const l = new THREE.PointLight(0xffa456, 0, 23, 1.6); scene.add(l); lampLights.push(l); }
const kidFill = new THREE.PointLight(0xffc68a, 3.2, 8, 1.5); scene.add(kidFill);

/* ================================================================
   Canvas textures
================================================================ */
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const glowTex = canvasTex(128, 128, (g, w, h) => {
  const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.18, 'rgba(255,255,255,.75)');
  r.addColorStop(.45, 'rgba(255,255,255,.22)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, w, h);
});
const dotTex = canvasTex(64, 64, (g, w, h) => {
  const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.5, 'rgba(255,255,255,.8)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, w, h);
});
// snow ground: x spans full chunk width (tracks follow the path!), y repeats every 16 units
const TW = 40;
const snowTex = canvasTex(1024, 256, (g, w, h) => {
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 9000; i++) {
    const a = Math.random() * .22;
    g.fillStyle = `rgba(${170 + Math.random() * 40|0},${185 + Math.random() * 40|0},235,${a})`;
    g.beginPath(); g.arc(Math.random() * w, Math.random() * h, Math.random() * 1.6 + .3, 0, 7); g.fill();
  }
  // sled tracks along the path
  const toX = u => (u + TW) / (2 * TW) * w;
  [-5.2, -4.5, -1.9, -1.2, 1.4, 2.1, 4.4, 5.1].forEach((u, k) => {
    g.strokeStyle = `rgba(130,150,205,${.16 + (k % 2) * .05})`; g.lineWidth = 3;
    g.beginPath();
    for (let y = 0; y <= h; y += 8) { const x = toX(u) + Math.sin(y / h * Math.PI * 2 + k) * 2.5; y ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke();
  });
  // softly compressed path zone
  const pg = g.createLinearGradient(toX(-9), 0, toX(9), 0);
  pg.addColorStop(0, 'rgba(160,175,220,0)'); pg.addColorStop(.12, 'rgba(160,175,220,.08)');
  pg.addColorStop(.88, 'rgba(160,175,220,.08)'); pg.addColorStop(1, 'rgba(160,175,220,0)');
  g.fillStyle = pg; g.fillRect(toX(-9), 0, toX(9) - toX(-9), h);
});
snowTex.wrapS = THREE.ClampToEdgeWrapping; snowTex.wrapT = THREE.RepeatWrapping;
snowTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

const knitTex = canvasTex(128, 128, (g, w, h) => {
  g.fillStyle = '#2f4f9e'; g.fillRect(0, 0, w, h);
  const rows = 16;
  for (let r = 0; r < rows; r++) {
    const y = r * h / rows;
    const band = (r >= 5 && r <= 8);
    g.fillStyle = band ? '#f3f0e6' : (r % 2 ? '#2a478f' : '#3458ab');
    g.fillRect(0, y, w, h / rows);
    if (band) { g.fillStyle = '#2f4f9e'; for (let x = 0; x < w; x += 16) { g.beginPath(); g.moveTo(x, y); g.lineTo(x + 8, y + h / rows); g.lineTo(x + 16, y); g.fill(); } }
    if (r === 11 || r === 2) { g.fillStyle = '#c8392e'; for (let x = 0; x < w; x += 8) g.fillRect(x, y + 2, 4, 4); }
  }
  for (let i = 0; i < 1600; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * .06})`; g.fillRect(Math.random() * w, Math.random() * h, 2, 1); }
});
knitTex.wrapS = knitTex.wrapT = THREE.RepeatWrapping; knitTex.repeat.set(3, 1);

const drawSkyline = spire => (g, w, h) => {
  const bldg = (x, bw, bh, col, lit) => {
    g.fillStyle = col; g.fillRect(x, h - bh, bw, bh);
    for (let yy = h - bh + 8; yy < h - 6; yy += 9) for (let xx = x + 4; xx < x + bw - 4; xx += 7) {
      if (Math.random() < lit) { g.fillStyle = ['#ffd27a', '#ffe9b5', '#ffb663', '#fff4d6'][Math.random() * 4 | 0]; g.globalAlpha = .45 + Math.random() * .5; g.fillRect(xx, yy, 3, 4); g.globalAlpha = 1; }
    }
  };
  // back layer
  for (let x = 0; x < w;) { const bw = 40 + Math.random() * 90; bldg(x, bw, 90 + Math.random() * 170, '#18214a', .18); x += bw + 2; }
  // front layer
  for (let x = -20; x < w;) { const bw = 50 + Math.random() * 110; if (Math.abs(x - 1000) > 140) bldg(x, bw, 60 + Math.random() * 130, '#111939', .3); x += bw + 4; }
  // the spire tower (2D fallback when the 3D Empire State model is missing)
  if (spire) {
  const sx = 1024; const tiers = [[150, 300], [118, 360], [86, 400], [56, 432], [30, 455]];
  tiers.forEach(([tw, th], i) => bldg(sx - tw / 2, tw, th, i ? '#141d42' : '#121a3d', .45 + i * .1));
  g.fillStyle = '#1b2550'; g.fillRect(sx - 2.5, h - 505, 5, 55);
  const tg = g.createRadialGradient(sx, h - 440, 0, sx, h - 440, 70);
  tg.addColorStop(0, 'rgba(255,220,160,.55)'); tg.addColorStop(1, 'rgba(255,200,140,0)');
  g.fillStyle = tg; g.fillRect(sx - 80, h - 520, 160, 160);
  }
  // haze fade at bottom
  g.globalCompositeOperation = 'destination-out';
  const fg = g.createLinearGradient(0, h - 150, 0, h);
  fg.addColorStop(0, 'rgba(0,0,0,0)'); fg.addColorStop(1, 'rgba(0,0,0,1)');
  g.fillStyle = fg; g.fillRect(0, h - 150, w, 150);
  g.globalCompositeOperation = 'source-over';
};
const skylineTex = canvasTex(2048, 512, drawSkyline(true));

/* ================================================================
   Sky dome + skyline
================================================================ */
const sky = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, fog: false,
  uniforms: { uTop: { value: new THREE.Color(0x02040c) }, uMid: { value: new THREE.Color(0x0a1132) }, uHor: { value: FOG }, uGlow: { value: new THREE.Color(0x9a5a3a) },
    uTime: { value: 0 }, uAur: { value: 0 }, uMoon: { value: new THREE.Vector3(-.38, .36, -.85).normalize() } },
  vertexShader: `varying vec3 vDir; void main(){ vDir=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform vec3 uTop,uMid,uHor,uGlow,uMoon; uniform float uTime,uAur; varying vec3 vDir;
    float h3(vec3 p){ return fract(sin(dot(p,vec3(12.9898,78.233,37.719)))*43758.5453); }
    void main(){ vec3 d=normalize(vDir); float y=d.y; vec3 c=mix(uHor,uMid,smoothstep(-.02,.22,y)); c=mix(c,uTop,smoothstep(.22,.75,y));
      float city=pow(max(0.,-d.z),2.)*exp(-abs(y+.03)*10.); c+=uGlow*city*.6; c=mix(c,uHor*.55,smoothstep(-.02,-.3,y));
      vec3 sp=floor(d*260.); float st=h3(sp);
      float tw=.55+.45*sin(uTime*(2.+st*5.)+st*60.);
      c+=vec3(.85,.9,1.)*step(.9965,st)*smoothstep(.12,.45,y)*tw*1.6;
      if(uAur>0.){ float az=atan(d.x,-d.z);
        float base=.30+.07*sin(az*2.3+uTime*.05)+.035*sin(az*6.1-uTime*.09)+.015*sin(az*15.+uTime*.2);
        float b=y-base; float cur=smoothstep(-.012,.0,b)*exp(-max(b,0.)*9.);
        float rays=.55+.45*sin(az*70.+uTime*.35+sin(az*9.)*3.)*sin(az*31.-uTime*.22);
        float mask=smoothstep(.05,.45,.5+.5*sin(az*1.3+uTime*.03+1.))*smoothstep(-.9,.2,-d.z);
        vec3 ac=mix(vec3(.12,1.,.5),vec3(.55,.18,.95),clamp(b*4.,0.,1.));
        c+=ac*cur*rays*mask*.55*uAur; }
      float md=dot(d,uMoon);
      c+=vec3(1.9,1.85,1.7)*smoothstep(.99955,.9997,md);
      c+=vec3(.35,.4,.6)*(pow(max(md,0.),900.)*.9+pow(max(md,0.),40.)*.12);
      gl_FragColor=vec4(c,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`
}));
sky.renderOrder = -10; scene.add(sky);
const mountainTex = canvasTex(2048, 512, (g, w, h) => {
  const ridges = {};
  const mkRidge = (ph) => { const N = 1024, a = new Float32Array(N + 1); a[0] = Math.random(); a[N] = Math.random();
    for (let step = N, r = 1; step > 1; step >>= 1, r *= .56) for (let i = step / 2; i < N; i += step) a[i] = (a[i - step / 2] + a[i + step / 2]) / 2 + (Math.random() - .5) * r;
    let mn = Infinity, mx = -Infinity; for (const v of a) { mn = Math.min(mn, v); mx = Math.max(mx, v); }
    for (let i = 0; i <= N; i++) a[i] = Math.pow((a[i] - mn) / (mx - mn), 1.5); return a; };
  const ry = (x, base, amp, k, ph) => { const a = ridges[ph] || (ridges[ph] = mkRidge(ph)); const f = x / w * 1024, i = Math.min(1023, f | 0), t = f - i; return base - amp * (a[i] * (1 - t) + a[i + 1] * t); };
  const poly = (f) => { g.beginPath(); g.moveTo(0, h); for (let x = 0; x <= w; x += 3) g.lineTo(x, f(x)); g.lineTo(w, h); g.closePath(); g.fill(); };
  [[330, 260, .0031, 1.3, '#56659a', '#1d2650'], [395, 170, .0049, 4.1, '#47568a', '#151d42'], [462, 110, .0077, 2.2, '#384677', '#0e1534']].forEach(([b, a, k, ph, sn, rk], li) => {
    g.fillStyle = sn; poly(x => ry(x, b, a, k, ph));
    g.fillStyle = rk; poly(x => ry(x, b, a, k, ph) + 12 + 34 * (.5 + .5 * Math.sin(x * .011 + ph * 5)) + Math.random() * 9 + 6 * Math.abs(Math.sin(x * .09)));
    if (li > 0) for (let v = 0; v < 7; v++) { // far-off villages glowing on the slopes
      const vx = Math.random() * w, vy = ry(vx, b, a, k, ph) + 70 + Math.random() * 60;
      for (let j = 0; j < 14; j++) { g.fillStyle = ['#ffd27a', '#ffb663', '#ffe9b5'][j % 3]; g.globalAlpha = .5 + Math.random() * .5; g.fillRect(vx + (Math.random() - .5) * 40, vy + (Math.random() - .5) * 12, 2, 2); }
      g.globalAlpha = 1;
    }
  });
  g.globalCompositeOperation = 'destination-out';
  const fg = g.createLinearGradient(0, h - 170, 0, h); fg.addColorStop(0, 'rgba(0,0,0,0)'); fg.addColorStop(1, 'rgba(0,0,0,1)');
  g.fillStyle = fg; g.fillRect(0, h - 170, w, 170); g.globalCompositeOperation = 'source-over';
});
/* Lofoten: steep granite peaks rising straight out of the sea, snow in the gullies, a few lights along the far shore */
const lofotenTex = canvasTex(2048, 512, (g, w, h) => {
  let seed = 41; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const range = (base, amp, peaks, rock, snow, far) => {
    const tops = []; for (let i = 0; i < peaks; i++) tops.push({ x: (i + .15 + rnd() * .7) / peaks * w, h: amp * (.45 + rnd() * .55), w: 60 + rnd() * 120 });
    const jag = []; for (let i = 0; i <= w / 4; i++) jag.push((rnd() - .5) * 11);
    const top = x => { let y = 0; for (const t of tops) { const d = Math.abs(x - t.x) / t.w; if (d < 1) y = Math.max(y, t.h * Math.pow(1 - d, .8)); } return base - y - jag[Math.min(jag.length - 1, x / 4 | 0)] * Math.min(1, y / 40); };
    g.beginPath(); g.moveTo(0, h); for (let x = 0; x <= w; x += 4) g.lineTo(x, top(x)); g.lineTo(w, h); g.closePath(); g.fillStyle = rock; g.fill();
    g.save(); g.clip();
    for (const t of tops) for (let k = 0; k < 16; k++) {   // snow gullies running down from each summit
      const x = t.x + (rnd() - .5) * t.w * .9, y = top(x) + rnd() * 26, len = 26 + rnd() * t.h * .55, lean = (x < t.x ? -1 : 1) * (.25 + rnd() * .5);
      g.beginPath(); g.moveTo(x, y); g.lineTo(x + lean * len + 3 + rnd() * 9, y + len); g.lineTo(x + lean * len * .7 - 3, y + len * .85); g.closePath(); g.fillStyle = snow; g.globalAlpha = .35 + rnd() * .55; g.fill();
    }
    g.globalAlpha = 1;
    for (let x = 0; x <= w; x += 4) { g.fillStyle = snow; g.globalAlpha = .8; g.fillRect(x, top(x), 4, 3 + rnd() * 4); }
    g.globalAlpha = 1; g.restore();
    if (!far) for (let v = 0; v < 8; v++) { const vx = rnd() * w; for (let j = 0; j < 12; j++) { g.fillStyle = ['#ffd27a', '#ffb663', '#ff8a5a'][j % 3]; g.globalAlpha = .55 + rnd() * .45; g.fillRect(vx + (rnd() - .5) * 52, base - 8 + rnd() * 6, 2, 2); g.fillRect(vx + (rnd() - .5) * 52, base + 6 + rnd() * 14, 1, 4); } g.globalAlpha = 1; }
  };
  range(372, 300, 7, '#27335c', '#8797c8', true);
  range(404, 205, 9, '#182244', '#7487bd', false);
  const sea = g.createLinearGradient(0, 404, 0, h); sea.addColorStop(0, 'rgba(22,48,72,.95)'); sea.addColorStop(1, 'rgba(8,18,36,1)'); g.fillStyle = sea; g.fillRect(0, 408, w, h - 408);
  g.globalCompositeOperation = 'destination-out';
  const fg = g.createLinearGradient(0, h - 90, 0, h); fg.addColorStop(0, 'rgba(0,0,0,0)'); fg.addColorStop(1, 'rgba(0,0,0,1)'); g.fillStyle = fg; g.fillRect(0, h - 90, w, 90); g.globalCompositeOperation = 'source-over';
});
LEVELS.floyen.bd = skylineTex; LEVELS.zermatt.bd = skylineTex; LEVELS.grindelwald.bd = skylineTex; LEVELS.niseko.bd = skylineTex; LEVELS.dolomittene.bd = skylineTex; LEVELS.hoppbakken.bd = skylineTex; LEVELS.park.bd = skylineTex; LEVELS.tirol.bd = mountainTex; LEVELS.lofoten.bd = lofotenTex;
{ const img = new Image(); img.onload = () => {   // the painted night panorama (art/bg.jpg) replaces Tirol's flat dark mountain silhouette
    const cv = document.createElement('canvas'); cv.width = 2048; cv.height = 512; const g = cv.getContext('2d');
    g.drawImage(img, 0, 20, img.width, Math.round(img.width / 4), 0, 0, 2048, 512);
    const m = g.createLinearGradient(0, 0, 0, 512); m.addColorStop(0, 'rgba(0,0,0,0)'); m.addColorStop(.12, 'rgba(0,0,0,1)'); m.addColorStop(.8, 'rgba(0,0,0,1)'); m.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalCompositeOperation = 'destination-in'; g.fillStyle = m; g.fillRect(0, 0, 2048, 512);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; LEVELS.tirol.bd = t; LEVELS.tirol.alpBg = true;
    if (typeof LV !== 'undefined' && LV && LV.id === 'tirol') { skyline.material.map = t; skyline.material.needsUpdate = true; } };
  img.src = 'art/bg.jpg'; }
let tiRaceTex = null;   // Tirol race: a painted village on its hill (art/bg_tirol_by.png) with the church as the anchor, in place of the bare mountain panorama
{ const img = new Image(); img.onload = () => {
    const cv = document.createElement('canvas'); cv.width = 2048; cv.height = 512; const g = cv.getContext('2d'), sh = Math.round(img.width / 4);
    g.drawImage(img, 0, Math.round((img.height - sh) * .62), img.width, sh, 0, 0, 2048, 512);
    const m = g.createLinearGradient(0, 0, 0, 512); m.addColorStop(0, 'rgba(0,0,0,0)'); m.addColorStop(.1, 'rgba(0,0,0,1)'); m.addColorStop(.74, 'rgba(0,0,0,1)'); m.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalCompositeOperation = 'destination-in'; g.fillStyle = m; g.fillRect(0, 0, 2048, 512);
    tiRaceTex = new THREE.CanvasTexture(cv); tiRaceTex.colorSpace = THREE.SRGBColorSpace; tiRaceTex.anisotropy = 4; };
  img.src = 'art/bg_tirol_by.png'; }
/* ---- LOCAL TEST: full-quality Empire State scan (models/esb_full.glb, ~165 MB, never published) ---- */
const ESB = { root: null, base: 0, sc: 17 };
function nightifyESB(m) {
  const n = m.clone(); n.fog = false; n.roughness = .85; n.metalness = 0;
  n.onBeforeCompile = sh => {
    sh.uniforms.uHaze = { value: FOG }; sh.uniforms.uBase = { value: 0 }; sh.uniforms.uSc = { value: ESB.sc }; n.userData.sh = sh;
    sh.vertexShader = 'varying vec3 vMW;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vMW=(modelMatrix*vec4(transformed,1.)).xyz;');
    sh.fragmentShader = 'uniform vec3 uHaze; uniform float uBase, uSc; varying vec3 vMW;\n' + sh.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
        float texLum = dot(diffuseColor.rgb, vec3(.299,.587,.114));
        diffuseColor.rgb *= vec3(.55, .6, .8);`)
      .replace('#include <opaque_fragment>', `{
        float y = (vMW.y - uBase) / uSc;                     // height in model units (0..11)
        float side = 1. - abs(normal.y);
        // windows: bright pixels of the daylight photo become warm lit windows
        float win = smoothstep(.42, .7, texLum) * side * step(y, 8.4);
        outgoingLight += vec3(2.2, 1.45, .7) * win * .35 + vec3(.06, .07, .11) * side;
        float crown = smoothstep(8.3, 8.7, y) * (1. - smoothstep(10.35, 10.5, y));
        vec3 cc = mix(vec3(1.5, .1, .08), vec3(.1, 1.3, .3), step(.5, fract(y * 2.3)));
        outgoingLight += cc * crown * (.4 + .35 * side);
        outgoingLight += vec3(1.6, 1.5, 1.4) * smoothstep(10.4, 10.6, y) * .7;
        float dd = length(vMW - cameraPosition);
        float hz = smoothstep(200., 1100., dd) * .55 + (1. - smoothstep(.6, 4.2, y)) * .75;
        outgoingLight = mix(outgoingLight, uHaze, clamp(hz, 0., .92));
      }
      #include <opaque_fragment>`);
  };
  return n;
}
async function loadESBFull() {
  try {
    const head = await fetch('models/esb_full.glb', { method: 'HEAD' }); if (!head.ok) return;
    const gltf = await new GLTFLoader().loadAsync('models/esb_full.glb');
    const root = gltf.scene, drop = [];
    root.traverse(o => { if (/batman/i.test(o.name)) drop.push(o); });
    drop.forEach(o => o.parent && o.parent.remove(o));                         // not part of the building
    const mats = new Map();
    root.traverse(o => { if (o.isMesh) { if (!mats.has(o.material)) mats.set(o.material, nightifyESB(o.material)); o.material = mats.get(o.material); o.frustumCulled = false; } });
    root.scale.setScalar(ESB.sc); root.rotation.y = .5; root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root); ESB.base = box.min.y;   // relative offset of the base
    const holder = new THREE.Group(); holder.add(root); scene.add(holder); ESB.root = holder; ESB.mats = [...mats.values()];
    LEVELS.park.bd = canvasTex(2048, 512, drawSkyline(false));
    if (LV.id === 'park') { skyline.material.map = LEVELS.park.bd; skyline.material.needsUpdate = true; }
    console.info('[esb] full model loaded (local test)');
  } catch (e) { console.warn('[esb] full model not loaded', e); }
}
function makeMountain(seed) {
  const g = new THREE.ConeGeometry(1, 1, 30, 16, false).translate(0, .5, 0);
  const pos = g.attributes.position, col = new Float32Array(pos.count * 3);
  const rock = new THREE.Color(0x2a3563), rock2 = new THREE.Color(0x36427a), snow = new THREE.Color(0xf2f5ff), snowB = new THREE.Color(0xb9c6ee), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), a = Math.atan2(z, x);
    const ridge = .28 * Math.sin(a * 3 + seed) + .16 * Math.sin(a * 7 + seed * 2.1) + .08 * Math.sin(a * 13 + seed * 3.3) + .06 * Math.sin(y * 11 + a * 5);
    const k = Math.max(.25, 1 + ridge * (.4 + .6 * (1 - y)));
    const yy = y < .999 ? y + .03 * Math.sin(a * 5 + seed + y * 7) : y;
    pos.setXYZ(i, x * k, yy, z * k);
    const sl = .3 + .1 * Math.sin(a * 4 + seed) + ridge * .22;
    const t = Math.min(1, Math.max(0, (y - sl) / .1));
    c.copy(Math.sin(a * 9 + seed) > 0 ? rock : rock2).lerp(Math.sin(a * 2 + seed) > -.2 ? snow : snowB, t);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.deleteAttribute('uv'); g.computeVertexNormals();
  return g;
}
const mtnMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: .9, fog: false });
mtnMat.onBeforeCompile = sh => {
  sh.uniforms.uHaze = { value: FOG };
  sh.vertexShader = 'varying vec3 vMW;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vMW=(modelMatrix*vec4(transformed,1.)).xyz;');
  sh.fragmentShader = 'uniform vec3 uHaze; varying vec3 vMW;\n' + sh.fragmentShader.replace('#include <opaque_fragment>',
    `{ float dd=length(vMW-cameraPosition); float hz=smoothstep(300.,1500.,dd)*.62; float low=smoothstep(-90.,-320.,vMW.y-cameraPosition.y)*.75;
       outgoingLight=mix(outgoingLight,uHaze,max(hz,low)); }
     #include <opaque_fragment>`);
};
const MTN_GEO = [1.1, 2.7, 4.3, 5.9].map(makeMountain);
const mtnGroup = new THREE.Group(); scene.add(mtnGroup);
const mtns = Array.from({ length: 12 }, (_, i) => { const m = new THREE.Mesh(MTN_GEO[i % 4], mtnMat); m.frustumCulled = false; mtnGroup.add(m); return { m, i }; });
function placeMountain(o, z) {
  const side = o.i % 2 ? 1 : -1, R = rand(260, 420), H = rand(780, 1100);
  const lat = side * (R * 1.5 * (1 - 160 / H) + rand(330, 620));
  o.m.position.set(cx(z) + lat, cy(z) - 170, z); o.m.scale.set(R, H, R * rand(.8, 1.2)); o.m.rotation.y = rand(0, 6.28);
}
function resetMountains() { mtns.forEach((o, i) => placeMountain(o, P.z + 120 - i * 120 - rand(0, 60))); }
function updateMountains() {
  mtnGroup.visible = LV.id === 'tirol' && !LEVELS.tirol.alpBg; if (!mtnGroup.visible) return;
  let minZ = Infinity; for (const o of mtns) minZ = Math.min(minZ, o.m.position.z);
  for (const o of mtns) if (o.m.position.z > camera.position.z + 420) { placeMountain(o, minZ - rand(100, 150)); minZ = o.m.position.z; }
}
const skyline = new THREE.Mesh(new THREE.PlaneGeometry(820, 205), new THREE.MeshBasicMaterial({ map: skylineTex, transparent: true, fog: false, depthWrite: false, color: new THREE.Color().setRGB(1.05, 1.0, 1.2) }));
scene.add(skyline);
const cityGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xb86a3c, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, opacity: .45 }));
cityGlow.scale.set(900, 260, 1); scene.add(cityGlow);

/* ================================================================
   Geometry helpers (vertex-coloured, merged = few draw calls)
================================================================ */
const vcMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .78, metalness: 0 });
vcMat.onBeforeCompile = sh => {
  sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>',
    `{ float rim=pow(clamp(1.-abs(dot(normal,normalize(vViewPosition))),0.,1.),3.); outgoingLight+=vec3(.3,.42,.85)*rim*.32; }
     #include <opaque_fragment>`);
};
const _M = new THREE.Matrix4(), _Q = new THREE.Quaternion(), _E = new THREE.Euler(), _V = new THREE.Vector3(), _S = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
function paint(geo, hex) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.deleteAttribute('uv');
  return g;
}
function xf(geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  _M.compose(_V.set(x, y, z), _Q.setFromEuler(_E.set(rx, ry, rz)), _S.set(sx, sy, sz));
  return geo.applyMatrix4(_M);
}
const P_ = (geo, hex, ...t) => xf(paint(geo, hex), ...t);
const merge = list => mergeGeometries(list);

// ---- prototypes
const vcLegacy = vcMat.onBeforeCompile;
const chunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .78, metalness: 0 }), houseMat = chunkMat.clone();   // same look as vcMat in the old renderer
chunkMat.onBeforeCompile = houseMat.onBeforeCompile = vcLegacy;
const C = {
  trunk: 0x3b2a1f, pine: 0x1b3a2d, pine2: 0x22473a, snow: 0xeef3ff, snowB: 0xdfe7fb, iron: 0x16191f, wood: 0x6a4428, woodL: 0xa8743f,
  red: 0xb52a22, bark: 0x2b2420
};
function makeConifer(v) {
  const L = [P_(new THREE.CylinderGeometry(.16, .26, 1.4, 6), C.trunk, 0, .7, 0)];
  const tiers = 3 + (v % 2);
  for (let i = 0; i < tiers; i++) {
    const r = 2.0 - i * (1.5 / tiers), h = 2.3 - i * .25, y = 1.3 + i * 1.12;
    L.push(P_(new THREE.ConeGeometry(r, h, 9), i % 2 ? C.pine : C.pine2, 0, y + h / 2, 0, 0, i * .4));
    L.push(P_(new THREE.ConeGeometry(r * .82, h * .5, 9), i ? C.snow : C.snowB, 0, y + h * .62, 0, 0, i * .4 + .2));
  }
  return merge(L);
}
function makeBare(v) {
  const L = [P_(new THREE.CylinderGeometry(.13, .32, 5.5, 6), C.bark, 0, 2.75, 0)];
  const n = 6 + v;
  for (let i = 0; i < n; i++) {
    const y = 2.2 + i * (3 / n), a = i * 2.4 + v, len = 2.4 - i * .15;
    const tilt = .75 + (i % 3) * .15;
    const g = paint(new THREE.CylinderGeometry(.025, .09, len, 5), C.bark);
    g.translate(0, len / 2, 0);
    xf(g, 0, y, 0, 0, a, tilt);
    L.push(g);
    const s = paint(new THREE.BoxGeometry(.11, .05, len * .7), C.snow);
    s.translate(0, .06, 0); s.rotateY(Math.PI / 2); s.translate(len * .35, 0, 0);
    xf(s, 0, y, 0, 0, a, tilt - Math.PI / 2 + .02);
    // snow on top of branch
    L.push(s);
  }
  return merge(L);
}
function makeLamp() {
  return merge([
    P_(new THREE.CylinderGeometry(.18, .24, .5, 8), C.iron, 0, .25, 0),
    P_(new THREE.CylinderGeometry(.06, .09, 3.6, 8), C.iron, 0, 2, 0),
    P_(new THREE.CylinderGeometry(.13, .08, .2, 8), C.iron, 0, 3.75, 0),
    P_(new THREE.CylinderGeometry(.24, .15, .45, 6), 0x2c2a26, 0, 4.05, 0),
    P_(new THREE.ConeGeometry(.32, .28, 6), C.iron, 0, 4.42, 0),
    P_(new THREE.ConeGeometry(.3, .12, 6), C.snow, 0, 4.55, 0),
    P_(new THREE.SphereGeometry(.05, 6, 4), C.iron, 0, 4.6, 0),
  ]);
}
function makeBench() {
  const L = [];
  for (let i = 0; i < 4; i++) L.push(P_(new THREE.BoxGeometry(1.9, .05, .12), C.wood, 0, .48, -.2 + i * .14));
  for (let i = 0; i < 3; i++) L.push(P_(new THREE.BoxGeometry(1.9, .1, .05), C.wood, 0, .7 + i * .16, .28, -.15));
  [-.8, .8].forEach(x => { L.push(P_(new THREE.BoxGeometry(.07, .5, .5), C.iron, x, .24, 0)); L.push(P_(new THREE.BoxGeometry(.07, .6, .06), C.iron, x, .78, .3)); });
  L.push(P_(new THREE.BoxGeometry(1.85, .08, .45), C.snow, 0, .55, -.02));
  return merge(L);
}
function makeSnowman() {
  return merge([
    P_(new THREE.SphereGeometry(.72, 14, 10), C.snow, 0, .6, 0),
    P_(new THREE.SphereGeometry(.52, 14, 10), C.snow, 0, 1.55, 0),
    P_(new THREE.SphereGeometry(.36, 14, 10), C.snow, 0, 2.25, 0),
    P_(new THREE.ConeGeometry(.07, .4, 6), 0xf07a22, 0, 2.25, .5, Math.PI / 2),
    P_(new THREE.SphereGeometry(.045, 6, 4), 0x111111, -.12, 2.36, .31), P_(new THREE.SphereGeometry(.045, 6, 4), 0x111111, .12, 2.36, .31),
    P_(new THREE.CylinderGeometry(.24, .24, .4, 12), 0x14151a, 0, 2.72, 0), P_(new THREE.CylinderGeometry(.38, .38, .04, 14), 0x14151a, 0, 2.53, 0),
    P_(new THREE.TorusGeometry(.4, .09, 6, 14), C.red, 0, 1.95, 0, Math.PI / 2),
    P_(new THREE.BoxGeometry(.14, .55, .05), C.red, .22, 1.7, .4, .1, 0, .15),
    P_(new THREE.CylinderGeometry(.02, .03, .9, 4), C.bark, .65, 1.75, 0, 0, 0, -1.0), P_(new THREE.CylinderGeometry(.02, .03, .9, 4), C.bark, -.65, 1.75, 0, 0, 0, 1.0),
  ]);
}
function makeRock() {
  return merge([
    P_(new THREE.IcosahedronGeometry(1, 0), 0x464c5e, 0, .35, 0, .3, .4, 0, 1.05, .7, 1),
    P_(new THREE.IcosahedronGeometry(.8, 0), C.snow, 0, .62, 0, .1, 1, 0, 1.08, .4, 1.0),
  ]);
}
/* trackside props, pickups, sleigh and church modelled in Blender (tools/blender/props.py); null = use the hand-built one */
const PROP = name => { const h = window.PROPS_PACK && window.PROPS_PACK[name]; return h ? packedGeo(h) : null; };
const railProto = PROP('fenceRail') || paint(new THREE.BoxGeometry(.08, .1, 1), C.wood);
const postProto = PROP('fencePost') || merge([P_(new THREE.BoxGeometry(.13, 1.2, .13), C.wood, 0, .6, 0), P_(new THREE.BoxGeometry(.17, .08, .17), C.snow, 0, 1.24, 0)]);
function paintRGB(geo, r, g, b) {
  const q = geo.index ? geo.toNonIndexed() : geo, n = q.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = r; a[i * 3 + 1] = g; a[i * 3 + 2] = b; }
  q.setAttribute('color', new THREE.BufferAttribute(a, 3)); q.deleteAttribute('uv'); return q;
}
// cosy brownstone townhouse, facade faces local +z at z=3
function makeHouse(brick, door) {
  const L = [P_(new THREE.BoxGeometry(6.4, 11, 6), brick, 0, 4.5, 0),
    P_(new THREE.BoxGeometry(6.9, .45, 6.5), 0x221c1a, 0, 10.2, 0), P_(new THREE.BoxGeometry(6.8, .3, 6.4), C.snow, 0, 10.55, 0),
    P_(new THREE.BoxGeometry(6.6, .25, .35), 0x2c2421, 0, 1.45, 3.05)];
  for (let k = 0; k < 5; k++) { // stoop with snow on each step
    L.push(P_(new THREE.BoxGeometry(1.7, 1.6 - k * .3, .42), 0x6a4a3a, -1.6, -.2 + (1.6 - k * .3) / 2, 3.2 + k * .4));
    L.push(P_(new THREE.BoxGeometry(1.6, .07, .38), C.snow, -1.6, -.2 + (1.6 - k * .3) + .03, 3.2 + k * .4));
  }
  L.push(P_(new THREE.BoxGeometry(1.15, 2.2, .12), door, -1.6, 2.55, 3.04));
  L.push(P_(new THREE.BoxGeometry(1.5, .2, .2), 0x2a2220, -1.6, 3.75, 3.08));
  L.push(P_(new THREE.TorusGeometry(.33, .1, 6, 14), 0x1f4a2a, -1.6, 2.95, 3.16));
  L.push(P_(new THREE.BoxGeometry(.22, .14, .08), 0xc0281e, -1.6, 2.65, 3.22));
  for (const [x, y, w] of [[.2, 2.6, 1], [1.9, 2.6, 1], [-1.6, 5.4, 1], [.2, 5.4, 1], [1.9, 5.4, 1], [-1.6, 8.1, 1], [.2, 8.1, 1], [1.9, 8.1, 1]]) {
    L.push(P_(new THREE.BoxGeometry(1.15, .12, .3), C.snow, x, y - .85, 3.12));               // snowy sill
    L.push(P_(new THREE.BoxGeometry(1.15, .16, .14), 0x2a2220, x, y + .85, 3.06));            // lintel
    L.push(P_(new THREE.BoxGeometry(.06, 1.5, .06), 0x1d1614, x, y, 3.05));                    // mullion
    L.push(P_(new THREE.BoxGeometry(.95, .06, .06), 0x1d1614, x, y + .2, 3.05));
  }
  return merge(L);
}
const WIN_POS = [[.2, 2.6], [1.9, 2.6], [-1.6, 5.4], [.2, 5.4], [1.9, 5.4], [-1.6, 8.1], [.2, 8.1], [1.9, 8.1]];
const WIN_LIT = [[2.6, 1.55, .62], [2.3, 1.2, .45], [2.8, 1.9, 1.0], [2.0, .95, .42]];
const winMat = new THREE.MeshBasicMaterial({ vertexColors: true }), fxWinMat = new THREE.MeshBasicMaterial({ vertexColors: true });
const iceGeo = new THREE.CircleGeometry(1, 32).rotateX(-Math.PI / 2);
const iceMat = new THREE.MeshStandardMaterial({ color: 0x9cc4ff, roughness: .06, metalness: .35, emissive: 0x16306a, emissiveIntensity: .5, transparent: true, opacity: .78, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 });
function makeChalet(plaster, wood, shutter) {
  const gable = new THREE.Shape(); gable.moveTo(-3.8, 0); gable.lineTo(3.8, 0); gable.lineTo(0, 2.35); gable.closePath();
  const L = [P_(new THREE.BoxGeometry(7.4, 12, 5.8), 0x5d5853, 0, -7.5, 0), P_(new THREE.BoxGeometry(7.6, 4.2, 6), plaster, 0, .5, 0), P_(new THREE.BoxGeometry(7.6, 2.5, 6), wood, 0, 3.85, 0),
    paint(new THREE.ExtrudeGeometry(gable, { depth: 6, bevelEnabled: false }).translate(0, 5.1, -3), wood)];
  for (const sd of [-1, 1]) {
    L.push(P_(new THREE.BoxGeometry(5.3, .3, 7.9), 0x3a2a22, sd * 2.0, 6.3, 0, 0, 0, -sd * .555));
    L.push(P_(new THREE.BoxGeometry(5.3, .26, 8.0), C.snow, sd * 1.92, 6.52, 0, 0, 0, -sd * .555));
  }
  L.push(P_(new THREE.BoxGeometry(7.3, .16, 1.15), wood, 0, 2.72, 3.55));
  L.push(P_(new THREE.BoxGeometry(7.3, .12, .1), wood, 0, 3.55, 4.08)); L.push(P_(new THREE.BoxGeometry(7.3, .1, .16), C.snow, 0, 3.65, 4.08));
  for (let x = -3.5; x <= 3.51; x += .5) L.push(P_(new THREE.BoxGeometry(.12, .8, .05), wood, x, 3.15, 4.08));
  for (const [x, y] of [[-2.2, 1.4], [2.2, 1.4], [-1.8, 3.9], [1.8, 3.9]]) {
    L.push(P_(new THREE.BoxGeometry(.34, 1.1, .06), shutter, x - .67, y, 3.04)); L.push(P_(new THREE.BoxGeometry(.34, 1.1, .06), shutter, x + .67, y, 3.04));
    L.push(P_(new THREE.BoxGeometry(1.1, .1, .25), C.snow, x, y - .58, 3.1));
  }
  L.push(P_(new THREE.BoxGeometry(1.1, 2, .1), 0x3a2416, 0, 1, 3.03));
  L.push(P_(new THREE.TorusGeometry(.28, .08, 6, 12), 0x1f4a2a, 0, 1.35, 3.12));
  L.push(P_(new THREE.BoxGeometry(.6, 1.5, .6), 0x5e5a56, 2.1, 7.1, -1.2)); L.push(P_(new THREE.BoxGeometry(.75, .18, .75), C.snow, 2.1, 7.9, -1.2));
  return merge(L);
}
function makeChurch() {
  const L = [P_(new THREE.BoxGeometry(2.6, 13, 2.6), 0xe4ddcf, 0, 4.5, 1.5), P_(new THREE.BoxGeometry(2.85, .3, 2.85), 0x6a6258, 0, 11.1, 1.5),
    P_(new THREE.SphereGeometry(1.2, 16, 12), 0x2d5a4b, 0, 12.4, 1.5, 0, 0, 0, 1, 1.3, 1), P_(new THREE.SphereGeometry(.34, 10, 8), 0x2d5a4b, 0, 14.0, 1.5),
    P_(new THREE.ConeGeometry(.09, 1.7, 6), 0xb08a3a, 0, 15.0, 1.5), P_(new THREE.SphereGeometry(1.0, 14, 8, 0, Math.PI * 2, 0, .9), C.snow, 0, 12.75, 1.5, 0, 0, 0, 1.04, .9, 1.04),
    P_(new THREE.BoxGeometry(5, 6.5, 9), 0xe4ddcf, 0, 1.5, -4.2)];
  for (const sd of [-1, 1]) { L.push(P_(new THREE.BoxGeometry(3.6, .3, 9.6), 0x3a2a24, sd * 1.45, 5.55, -4.2, 0, 0, -sd * .62)); L.push(P_(new THREE.BoxGeometry(3.6, .25, 9.7), C.snow, sd * 1.4, 5.75, -4.2, 0, 0, -sd * .62)); }
  return merge(L);
}
function makeLampWood() {
  return merge([P_(new THREE.BoxGeometry(.2, 3.9, .2), 0x3d2817, 0, 1.95, 0), P_(new THREE.BoxGeometry(.16, .16, .7), 0x3d2817, 0, 3.75, .25),
    P_(new THREE.CylinderGeometry(.24, .15, .45, 6), 0x2c2a26, 0, 4.05, 0), P_(new THREE.ConeGeometry(.32, .28, 6), C.iron, 0, 4.42, 0), P_(new THREE.ConeGeometry(.3, .12, 6), C.snow, 0, 4.55, 0)]);
}
const CHALET_WIN = [[-2.2, 1.4, .9, 1.0], [2.2, 1.4, .9, 1.0], [-1.8, 3.9, .9, 1.0], [1.8, 3.9, .9, 1.0], [0, 6.0, .75, .85]];
const CHURCH_WIN = [[0, 9.4, 1.25, 1.25, 1], [0, 6.6, .55, 1.3], [0, 3.8, .55, 1.3]];
const torchProto = PROP('torch') || merge([P_(new THREE.CylinderGeometry(.045, .065, 1.95, 6), 0x3a2414, 0, .97, 0), P_(new THREE.CylinderGeometry(.13, .06, .26, 8), C.iron, 0, 2.0, 0),
  P_(new THREE.SphereGeometry(.3, 8, 6), C.snow, 0, 0, 0, 0, 0, 0, 1, .35, 1)]);
const flameMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(3.2, 1.25, .3), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
const flameCoreMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(4.5, 3.2, 1.4), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
function updateFlames(dt) {
  const bk = .55 + .45 * Math.sin(G.T * 9); plowGlowMat.opacity = bk;
  for (const c of chunks) if (c.flames) for (const f of c.flames) {
    const t = G.T * 1.0 + f.ph, k = 1 + .16 * Math.sin(t * 17) + .1 * Math.sin(t * 29) + .06 * Math.sin(t * 47);
    const fk = GFX && GFX.on ? .62 : 1; f.o.scale.set(.95 * k * fk, 1.55 * k * fk, 1); f.cr.scale.setScalar(.42 * k * fk);
    f.o.position.y = f.p.y + .12 + .05 * Math.sin(t * 13); f.cr.position.y = f.p.y + .02;
    const dz = P.z - f.p.z;
    if (dz > -4 && dz < 40 && Math.random() < dt * 3.5) fx.emit(f.p.x, f.p.y + .25, f.p.z, rand(-.4, .4), rand(1.5, 3.2), rand(-.4, .4), rand(.6, 1.2), rand(.05, .1), 1, 3.2, 1.5, .4);
  }
}
function makePlow() {    // orange snowplough truck: drive around it (blocks a lane)
  return merge([
    P_(new THREE.BoxGeometry(1.9, 1.5, 2.6), 0xe0701c, 0, 1.25, -.6), P_(new THREE.BoxGeometry(1.85, 1.35, 1.5), 0xe57a22, 0, 1.75, 1.3),
    P_(new THREE.BoxGeometry(1.7, .7, .06), 0x9fc4ff, 0, 2.05, 2.06), P_(new THREE.BoxGeometry(1.95, .22, 2.7), C.snow, 0, 2.1, -.6), P_(new THREE.BoxGeometry(1.9, .2, 1.55), C.snow, 0, 2.52, 1.3),
    P_(new THREE.BoxGeometry(2.5, .85, .18), 0xf2c21c, 0, .5, 2.55, -.25), P_(new THREE.BoxGeometry(2.6, .14, .3), 0x333333, 0, .1, 2.6),
    ...[[-.95, -1.3], [.95, -1.3], [-.95, 1.1], [.95, 1.1]].map(([x, z]) => P_(new THREE.CylinderGeometry(.42, .42, .3, 12), 0x16161a, x, .42, z, 0, 0, Math.PI / 2)),
    P_(new THREE.BoxGeometry(.5, .12, .25), 0x222222, 0, 2.5, 1.3), P_(new THREE.BoxGeometry(1.95, .12, .12), 0x222222, 0, .95, 2.06)]);
}
let bannerParts;
function makeBanner(halfW) {   // string of lights + banner between two poles: duck under it
  if (bannerParts === undefined) { const post = PROP('bannerPost'), cloth = PROP('bannerCloth'); bannerParts = post && cloth ? { post, cloth } : null; }
  if (bannerParts) {
    const g = [bannerParts.post.clone().translate(-halfW, 0, 0), bannerParts.post.clone().translate(halfW, 0, 0), bannerParts.cloth.clone().scale(halfW * 2, 1, 1)], m = merge(g);
    g.forEach(q => q.dispose()); return m;
  }
  const w = halfW, L = [P_(new THREE.BoxGeometry(.14, 2.6, .14), 0x3a2414, -w, 1.3, 0), P_(new THREE.BoxGeometry(.14, 2.6, .14), 0x3a2414, w, 1.3, 0),
    P_(new THREE.BoxGeometry(.24, .1, .24), C.snow, -w, 2.64, 0), P_(new THREE.BoxGeometry(.24, .1, .24), C.snow, w, 2.64, 0),
    P_(new THREE.BoxGeometry(w * 2, .55, .06), 0xb52a22, 0, 1.78, 0), P_(new THREE.BoxGeometry(w * 2, .07, .08), 0xf0c050, 0, 2.08, 0), P_(new THREE.BoxGeometry(w * 2, .07, .08), 0xf0c050, 0, 1.49, 0)];
  for (let x = -w + .5; x < w - .3; x += 1.1) L.push(P_(new THREE.BoxGeometry(.5, .32, .07), 0xf6f1e4, x, 1.78, .02));   // little white flags
  return merge(L);
}
const plowProto = makePlow();
const plowGlowMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(3, 1.4, .2), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
function makeGroomer() {   // snow groomer / piste basher, facing +z (towards the player)
  const red = 0xc8231c, red2 = 0xa81a15, blk = 0x18181c, glass = 0x1d2b48, steel = 0xb8bec8, L = [];
  for (const sd of [-1, 1]) {
    const x = sd * .92;
    L.push(P_(new THREE.BoxGeometry(.66, .62, 3.5), blk, x, .42, 0));
    L.push(P_(new THREE.CylinderGeometry(.42, .42, .66, 14), blk, x, .42, 1.75, 0, 0, Math.PI / 2));
    L.push(P_(new THREE.CylinderGeometry(.42, .42, .66, 14), blk, x, .42, -1.75, 0, 0, Math.PI / 2));
    for (let z = -1.6; z <= 1.61; z += .32) L.push(P_(new THREE.BoxGeometry(.7, .05, .1), 0x3a3a42, x, .75, z));   // cleats on top
    for (const z of [-1.1, 0, 1.1]) L.push(P_(new THREE.CylinderGeometry(.24, .24, .7, 10), 0x55555e, x, .4, z, 0, 0, Math.PI / 2));
    L.push(P_(new THREE.BoxGeometry(.7, .12, 3.4), C.snow, x, .78, 0));
  }
  L.push(P_(new THREE.BoxGeometry(1.5, .55, 3.3), red2, 0, .95, -.05));                       // chassis
  L.push(P_(new THREE.BoxGeometry(1.75, .5, 2.2), red, 0, 1.35, -.55));                       // engine deck
  L.push(P_(new THREE.BoxGeometry(1.7, 1.25, 1.55), red, 0, 1.95, .55));                      // cab
  L.push(P_(new THREE.BoxGeometry(1.74, .08, 1.6), 0xeeeeee, 0, 2.62, .55));                  // white roof
  L.push(P_(new THREE.BoxGeometry(1.5, .62, .06), glass, 0, 2.12, 1.34, -.12));              // windscreen
  for (const sd of [-1, 1]) L.push(P_(new THREE.BoxGeometry(.06, .58, 1.2), glass, sd * .86, 2.12, .55));
  L.push(P_(new THREE.BoxGeometry(1.5, .14, .14), blk, 0, 2.74, 1.1));                        // light bar
  L.push(P_(new THREE.BoxGeometry(.12, .5, .12), steel, .55, 2.0, -1.4));                     // exhaust
  // front blade on two arms
  L.push(P_(new THREE.BoxGeometry(2.55, .95, .14), 0xe8b416, 0, .62, 2.55, -.18));
  L.push(P_(new THREE.BoxGeometry(2.6, .12, .3), steel, 0, .14, 2.62));
  for (const sd of [-1, 1]) L.push(P_(new THREE.BoxGeometry(.14, .14, 1.0), steel, sd * .55, .75, 2.05, .25));
  L.push(P_(new THREE.BoxGeometry(2.4, .35, .5), C.snow, 0, .3, 2.95));                        // snow pushed by the blade
  // rear tiller + finisher comb
  L.push(P_(new THREE.BoxGeometry(2.5, .5, .75), 0x6b6f78, 0, .45, -2.45));
  for (let x = -1.15; x <= 1.16; x += .23) L.push(P_(new THREE.BoxGeometry(.05, .22, .5), 0x4a4d55, x, .15, -2.95));
  return merge(L);
}
/* the groomers modelled in Blender (tools/blender/groomers.py -> models/groomers.js); the hand-built ones are the fallback */
function packedGeo(h) {
  const raw = (s, T) => { const a = atob(s), u = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) u[i] = a.charCodeAt(i); return new T(u.buffer); };
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(raw(h.pos, Int16Array), v => v / 1000), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(raw(h.nrm, Int8Array), v => v / 127), 3));
  g.setAttribute('color', new THREE.BufferAttribute(Float32Array.from(raw(h.col, Uint8Array), v => Math.pow(v / 255, 2.2)), 3));
  g.computeBoundingSphere(); return g;
}
const GROOM = (() => { try { return window.GROOMERS_PACK ? Object.fromEntries(Object.entries(window.GROOMERS_PACK).map(([k, h]) => [k, packedGeo(h)])) : null; } catch (e) { console.warn('[groomers] using the old models', e); return null; } })();
const REAL = GROOM && GROOM.real || null;        // the true-to-life piste basher: for every groomer you only drive past
const groomerProto = REAL || (GROOM ? GROOM.groomer : makeGroomer());
const headMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(4, 3.8, 3.3), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
const beamMat = new THREE.MeshBasicMaterial({ map: glowTex, color: 0xfff1d6, transparent: true, opacity: .55, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
const beamGeo = new THREE.PlaneGeometry(4.5, 11).rotateX(-Math.PI / 2).translate(0, 0, 7.5);
const groomers = [];
const groomerPool = Array.from({ length: 12 }, () => {
  const g = new THREE.Group(), m = new THREE.Mesh(groomerProto, vcMat); m.castShadow = m.receiveShadow = true; g.add(m);
  for (const x of [-.6, -.2, .2, .6]) { const sp = new THREE.Sprite(headMat); sp.position.set(x, 2.74, 1.2); sp.scale.setScalar(.75); g.add(sp); }
  for (const x of [-.55, .55]) { const sp = new THREE.Sprite(headMat); sp.position.set(REAL ? x * .91 : x, REAL ? 1.26 : 1.55, REAL ? 1.84 : 1.36); sp.scale.setScalar(.6); g.add(sp); }
  const bc = new THREE.Sprite(plowGlowMat); bc.position.set(0, 2.95, .2); bc.scale.setScalar(1.3); g.add(bc);
  const beam = new THREE.Mesh(beamGeo, beamMat); beam.position.y = .08; g.add(beam);
  g.visible = false; scene.add(g); return { g, used: false };
});
function spawnGroomer(u, z, lane, moving, gv) {
  const it = groomerPool.find(x => !x.used); if (!it) return false;
  it.used = true; it.g.visible = true;
  groomers.push({ it, u, z, z0: z, lane, v: moving ? (gv || 8.5) : 0, moving, maxRun: 11, warned: false, t: rand(0, 6) });
  return true;
}
/* ---- rigged stag crossing the path: procedural skeleton in the vertex shader ----
   The Meshy stag is a static mesh (height 1, facing +z). Measured from the geometry: front legs at
   z≈.12, hind legs at z≈-.25, shoulder/hip at y≈.40, body .30-.55, head and antlers forward and up.
   Each leg rotates about its hip in a trot (diagonal pairs in step), the hoof lifts on the forward
   swing, the body bobs and the head nods. The same deformation runs in the shadow pass. */
const STAG_WALK = `
uniform float uPh, uAmp, uGal;
vec3 stagWalk(vec3 p) {
  float hipY = .40;
  float w = 1. - smoothstep(.30, .44, p.y);
  if (w > 0.) {
    bool front = p.z > -.06, left = p.x > 0.;
    float pz = front ? .12 : -.25;
    float ph = uPh + (uGal > .5 ? ((front ? 0. : 2.3) + (left ? .35 : 0.)) : ((left == front) ? 0. : 3.14159));   // gallop: pairs, trot: diagonals
    float ang = sin(ph) * .42 * uAmp * w;
    vec2 r = vec2(p.z - pz, p.y - hipY);
    float c = cos(ang), s = sin(ang);
    r = vec2(c * r.x - s * r.y, s * r.x + c * r.y);
    p.z = pz + r.x; p.y = hipY + r.y;
    p.y += max(0., cos(ph)) * .035 * uAmp * w * (1. - p.y / hipY);
  }
  float bw = smoothstep(.30, .44, p.y);
  p.y += abs(sin(uPh)) * .012 * uAmp * bw;
  float hw = smoothstep(.5, .65, p.y) * smoothstep(.1, .2, p.z);
  p.z += sin(uPh * 2.) * .01 * uAmp * hw; p.y += sin(uPh * 2. + .6) * .012 * uAmp * hw;
  return p;
}`;
const crossers = [], crosserPool = [];
function rigStag(mat, uni) {
  queueMicrotask(() => { if (GFX && mat.isMeshStandardMaterial) GFX.patchRig(mat); });
  mat.onBeforeCompile = sh => {
    sh.uniforms.uPh = uni.uPh; sh.uniforms.uAmp = uni.uAmp; sh.uniforms.uGal = uni.uGal || { value: 0 };
    sh.vertexShader = STAG_WALK + '\n' + sh.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = stagWalk(vec3(position));');
    if (mat.isMeshStandardMaterial) sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>',
      '{ float rim=pow(clamp(1.-abs(dot(normal,normalize(vViewPosition))),0.,1.),3.); outgoingLight+=vec3(.3,.42,.85)*rim*.3; }\n#include <opaque_fragment>');
  };
}
function buildCrossers(geo, map) {
  for (let i = 0; i < 2; i++) {
    const uni = { uPh: { value: 0 }, uAmp: { value: 1 } };
    const mat = new THREE.MeshStandardMaterial({ map, roughness: .85, metalness: 0 }); rigStag(mat, uni);
    const dm = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }); rigStag(dm, uni);
    const m = new THREE.Mesh(geo, mat); m.customDepthMaterial = dm; m.castShadow = true; m.scale.setScalar(2.15); m.visible = false; scene.add(m);
    crosserPool.push({ m, uni, used: false });
  }
}
let crossT = 6;
function freeCrossers() { crossers.splice(0).forEach(c => { c.it.used = false; c.it.m.visible = false; }); crossT = rand(5, 9); }
function spawnCrosser() {
  const it = crosserPool.find(c => !c.used); if (!it) return;
  const z = P.z - rand(58, 78), side = Math.random() < .5 ? -1 : 1;
  for (const c of nearbyChunks(z)) for (const o of c.colliders) if (Math.abs(o.z - z) < 9) return;   // never on top of an obstacle row
  for (const g of groomers) if (Math.abs(g.z - z) < 11) return;
  it.used = true; it.m.visible = true;
  crossers.push({ it, z, u: -side * (halfW(z) + 4.5), dir: side, v: rand(3.2, 4.2), ph: rand(0, 6), scared: 0, hop: 0, np: false, hit: false });
}
function startle(c) { if (c.scared) return; c.scared = 1; c.v = 10; pop('SKVATT!', wpos(c.u, c.z, 3), 'small blue'); }
function updateCrossers(dt) {
  if (FEATURES.stagCross && state === 'play') { crossT -= dt; if (crossT <= 0) { crossT = LV.id === 'tirol' ? rand(7, 12) : rand(10, 17); spawnCrosser(); } }
  for (let i = crossers.length - 1; i >= 0; i--) {
    const c = crossers[i];
    if (!c.scared && P.z - c.z < 12 && Math.abs(c.u - P.lat) < 4) startle(c);       // it bolts when you come close
    c.u += c.dir * c.v * dt;
    c.ph += dt * c.v * (c.scared ? 1.7 : 2.4);
    c.it.uni.uPh.value = c.ph; c.it.uni.uAmp.value = c.scared ? 1.35 : 1;
    c.hop = c.scared ? Math.abs(Math.sin(c.ph * .5)) * .45 : 0;
    placeOnPath(c.it.m, c.u, c.z, c.hop - .05, c.dir * Math.PI / 2);
    if (c.z > P.z + 15 || Math.abs(c.u) > halfW(c.z) + 9) { c.it.used = false; c.it.m.visible = false; crossers.splice(i, 1); }
  }
}
function crosserHit() {
  for (const c of crossers) {
    const du = Math.abs(c.u - P.lat), dz = c.z - P.z;
    if (!c.hit && dz > -1.25 && dz < .6 && du < 1.25 && P.h < 1.7) { c.hit = true; crashPlayer({ u: c.u }, 'hjort som krysser'); startle(c); }
    if (!c.np && dz > 1.4 && dz < 5) { c.np = true; if (!c.hit && du < 3 && P.inv <= 0) nearMiss('HJORT!', 90); }
  }
}
function freeGroomers() { groomers.splice(0).forEach(g => { g.it.used = false; g.it.g.visible = false; }); }

/* ---- standing groomers: lights off, a faint warm cab light. P: blade down + snow ramp. T: blade up. ---- */
function makeParked(ramp) {   // a long parked groomer: tracks, red body, glass band, red roof deck with patchy snow
  const RH = PHYS.ROOF_HEIGHT, red = 0xc8231c, red2 = 0xa81a15, blk = 0x18181c, glass = 0x1d2b48, steel = 0xb8bec8, yel = 0xe8b416, L = [];
  for (const sd of [-1, 1]) {                                                                              // tracks along the full length
    const x = sd * .95;
    L.push(P_(new THREE.BoxGeometry(.6, .62, 4.9), blk, x, .42, -.1));
    for (const z of [2.35, -2.55]) L.push(P_(new THREE.CylinderGeometry(.42, .42, .62, 14), blk, x, .42, z, 0, 0, Math.PI / 2));
    for (let z = -2.4; z <= 2.21; z += .34) L.push(P_(new THREE.BoxGeometry(.64, .05, .1), 0x3a3a42, x, .75, z));
    for (const z of [-1.5, -.1, 1.3]) L.push(P_(new THREE.CylinderGeometry(.24, .24, .64, 10), 0x55555e, x, .4, z, 0, 0, Math.PI / 2));
    L.push(P_(new THREE.BoxGeometry(.64, .1, 4.6), C.snow, x, .79, -.1));
  }
  L.push(P_(new THREE.BoxGeometry(1.5, .5, 5.0), red2, 0, .95, -.1));                                     // chassis
  L.push(P_(new THREE.BoxGeometry(1.8, .55, 5.7), red, 0, 1.45, -.1));                                    // body
  L.push(P_(new THREE.BoxGeometry(1.86, .07, 5.76), 0xeeeeee, 0, 1.2, -.1));                              // white stripe
  L.push(P_(new THREE.BoxGeometry(1.7, .4, 5.5), glass, 0, 1.92, -.1));                                   // glass band all round
  for (const z of [-2.8, -1.2, .4, 2.0, 2.6]) for (const sd of [-1, 1]) L.push(P_(new THREE.BoxGeometry(.08, .42, .14), red, sd * .86, 1.92, z));
  L.push(P_(new THREE.BoxGeometry(1.9, .16, 5.95), red, 0, RH - .08, -.05));                               // roof deck, red edge shows
  for (const [x, z, w, l] of [[-.45, -2.3, .7, 1.0], [.35, -.2, .9, .8], [-.3, 1.9, .8, .7]]) L.push(P_(new THREE.BoxGeometry(w, .05, l), C.snow, x, RH + .02, z));   // a little snow on a red roof
  for (const z of [-2.98, 2.88]) for (let x = -.84; x <= .85; x += .28)                                    // hazard stripes on the roof ends
    L.push(P_(new THREE.BoxGeometry(.14, .1, .08), (Math.round(x / .28) & 1) ? blk : yel, x, RH - .05, z));
  L.push(P_(new THREE.CylinderGeometry(.12, .14, .16, 12), 0xd9781a, .7, RH + .08, -2.7));                 // beacon (off)
  L.push(P_(new THREE.BoxGeometry(1.4, .12, .12), blk, 0, RH - .3, 2.98));                                 // light bar (off)
  L.push(P_(new THREE.BoxGeometry(2.4, .45, .5), 0x6b6f78, 0, .4, -3.0));                                  // tiller
  for (let x = -1.1; x <= 1.11; x += .22) L.push(P_(new THREE.BoxGeometry(.05, .22, .4), 0x4a4d55, x, .12, -3.35));
  if (ramp) {
    L.push(P_(new THREE.BoxGeometry(2.7, .8, .14), yel, 0, .42, 3.05, -.12));                              // blade down, its ends show beside the pile
    for (const sd of [-1, 1]) L.push(P_(new THREE.BoxGeometry(.14, .14, .7), steel, sd * .55, .7, 2.75, .15));
    const len = 3.8, ang = Math.atan2(RH, len), sh = new THREE.Shape();                                   // a narrow snow ramp: the red machine shows on both sides
    sh.moveTo(0, 0); sh.lineTo(len, 0); sh.lineTo(0, RH + .02); sh.lineTo(0, 0);
    L.push(P_(new THREE.ExtrudeGeometry(sh, { depth: 1.5, bevelEnabled: false }).rotateY(-Math.PI / 2).translate(.75, 0, 3.1), 0xe6edf8));
    for (const d of [.9, 2.0, 3.1]) {                                                                       // yellow chevrons pointing up the ramp
      const t = d / Math.hypot(RH, len);
      for (const sd of [-1, 1]) L.push(xf(xf(P_(new THREE.BoxGeometry(.62, .03, .14), 0xffb21a), sd * .24, 0, 0, 0, -sd * .7), 0, RH * t + .03, 3.1 + len * (1 - t), ang));
    }
    L.push(P_(new THREE.SphereGeometry(1, 12, 8), 0xe6edf8, 0, .02, 3.1 + len, 0, 0, 0, .8, .18, .4));        // soft toe
    for (const sd of [-1, 1]) {                                                                             // orange marker poles at the toe
      L.push(P_(new THREE.CylinderGeometry(.04, .04, 1.3, 6), 0xff7a1a, sd * 1.05, .65, 3.1 + len));
      L.push(P_(new THREE.CylinderGeometry(.05, .05, .25, 6), blk, sd * 1.05, 1.3, 3.1 + len));
    }
  } else {
    L.push(P_(new THREE.BoxGeometry(2.7, .85, .14), yel, 0, 1.25, 3.3, .45));                              // blade up, hazard stripes
    for (let x = -1.1; x <= 1.11; x += .44) L.push(P_(new THREE.BoxGeometry(.16, .8, .02), blk, x, 1.25, 3.39, .45, 0, .6));
    for (const sd of [-1, 1]) L.push(P_(new THREE.BoxGeometry(.14, .14, 1.0), steel, sd * .55, 1.0, 2.8, -.35));
  }
  return merge(L);
}
let parkedProto = null;   // built on first use (PHYS is defined further down)
const cabMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(1.4, .8, .35), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .45 });
const beaconMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(3, 1.5, .25), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 });   // parked: slow amber blink
const machines = [];
let machinePool = null;
const makeMachinePool = () => Array.from({ length: 16 }, () => {
  const g = new THREE.Group(), mP = new THREE.Mesh(parkedProto.P, vcMat), mT = new THREE.Mesh(parkedProto.T, vcMat);
  for (const m of [mP, mT]) { m.castShadow = m.receiveShadow = true; g.add(m); }
  const cab = new THREE.Sprite(cabMat); cab.position.set(0, 1.92, 2.2); cab.scale.setScalar(1.1); g.add(cab);
  const bc = new THREE.Sprite(beaconMat); bc.position.set(.7, PHYS.ROOF_HEIGHT + .3, -2.7); bc.scale.setScalar(1.2); g.add(bc);
  let mR = null; if (REAL) { mR = new THREE.Mesh(REAL, vcMat); mR.castShadow = mR.receiveShadow = true; mR.visible = false; g.add(mR); }
  g.visible = false; scene.add(g); return { g, mP, mT, mR, cab, bc, used: false };
});
function spawnMachine(z, lane, ramp, cont, gap, rampRun, runEnd) {
  if (!machinePool) { parkedProto = GROOM ? { P: GROOM.parkedRamp, T: GROOM.parkedBlock } : { P: makeParked(true), T: makeParked(false) }; machinePool = makeMachinePool(); }
  const it = machinePool.find(x => !x.used); if (!it) return;
  it.used = true; it.g.visible = true; it.mP.visible = ramp; it.mT.visible = !ramp;
  machines.push({ it, z, lane, ramp, cont, gap, rampRun, runEnd, u: laneU(lane, z) });
  placeOnPath(it.g, laneU(lane, z), z);
  styleMachines();
}
/* which look a standing groomer gets. Flat roof (rideable) when it has a ramp, belongs to a run with a ramp, or stands beside
   such a run (you can swerve over from that roof). Otherwise the true-to-life machine. Looks only: the collision is the same. */
function styleMachines() {
  for (const m of machines) {
    let real = !!REAL && !m.ramp && !m.rampRun && !machines.some(o => o !== m && o.lane !== m.lane && (o.ramp || o.rampRun) && Math.abs(o.z - m.z) < PHYS.machineLen + 3);
    if (real && Math.abs(P.lat - m.u) < 1.5 && Math.abs(P.z - m.z) < 5 && P.h > 1.7 && P.rocketT <= 0) m.landed = true;   // landed on it after all: give it a roof
    if (m.landed) real = false;
    const it = m.it; if (it.mR) it.mR.visible = real;
    it.mT.visible = !m.ramp && !real; it.mP.visible = m.ramp; it.cab.visible = !real;
    it.bc.position.set(real ? 0 : .7, real ? 2.95 : PHYS.ROOF_HEIGHT + .3, real ? .2 : -2.7); m.real = real;
  }
}
function freeMachines() { machines.splice(0).forEach(m => { m.it.used = false; m.it.g.visible = false; }); }
function updateMachines() {
  styleMachines();
  beaconMat.opacity = Math.max(0, Math.sin(G.T * 3.2)) ** 3 * .85;
  for (let i = machines.length - 1; i >= 0; i--) { const m = machines[i]; if (m.z > P.z + 20 + (m.runEnd || 6)) { m.it.used = false; m.it.g.visible = false; machines.splice(i, 1); } }
}
function machineHit() {
  for (const m of machines) {
    markSeen(m);
    if (!m.np && machineHits(m, pState())) { m.np = true; if (G.turboT > 0) crashPlayer(m, 'tråkkemaskin'); else if (P.inv <= 0) { crashPlayer({ u: m.u, seenT: m.seenT }, m.ramp ? 'tråkkemaskin (rampe)' : 'tråkkemaskin (står)'); return; } }
  }
}

/* ---- spectacle stretches in the game: speed arrows, the loop, the bridge over the creek, halfpipe lights ---- */
const padTex = (() => { const c = document.createElement('canvas'); c.width = 64; c.height = 128; const g = c.getContext('2d');
  g.lineWidth = 11; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#fff';
  for (const y of [22, 64, 106]) { g.beginPath(); g.moveTo(10, y + 16); g.lineTo(32, y - 8); g.lineTo(54, y + 16); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; })();
const padMat = new THREE.MeshBasicMaterial({ map: padTex, color: new THREE.Color().setRGB(2.6, 1.5, .35), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, fog: false });
const padGeo = new THREE.PlaneGeometry(1.9, 3.8).rotateX(-Math.PI / 2);
const pads = [], padPool = Array.from({ length: 12 }, () => { const m = new THREE.Mesh(padGeo, padMat); m.visible = false; scene.add(m); return { m, used: false }; });
function spawnPad(lane, z) { const it = padPool.find(x => !x.used); if (!it) return; it.used = true; it.m.visible = true; pads.push({ it, lane, z }); const u = laneU(lane, z); placeOnPath(it.m, u, z, .06); it.m.rotation.z = Math.atan((spH(u + .15, z, false) - spH(u - .15, z, false)) / .3); }
function freePads() { pads.splice(0).forEach(p => { p.it.used = false; p.it.m.visible = false; }); }
function updatePads(dt) {
  padTex.offset.y = (padTex.offset.y + dt * 1.6) % 1;
  if (!(SP.on && spHold(spSlotG(Math.max(0, Math.floor(-P.z / SPX.every))), -P.z)) && !P.loop && !(P.big && P.big.lip)) P.spBoost = Math.max(0, (P.spBoost || 0) - SPX.padDecay * dt);
  for (let i = pads.length - 1; i >= 0; i--) {
    const q = pads[i];
    if (state === 'play' && !q.hit && Math.abs(P.z - q.z) < 1.9 && P.lane === q.lane && P.h < 1.2 && !P.loop) {
      q.hit = true; P.spBoost = Math.min(SPX.padMax, P.spBoost + SPX.padBoost); P.speed = Math.min(P.speed + SPX.padBoost, Math.max(P.speed, PHYS.speedAt(G.dist, zoneW(P.z), LV) + SPX.padMax)); G.pads = (G.pads || 0) + 1;   // never more than padMax over the plan
      pop('FART!', wpos(P.lat, P.z - 3, 2.2), 'small gold'); buzz(8); G.shake = Math.max(G.shake, .12);
      wpos(P.lat, P.z, .2, _a); fx.burst(_a, 14, 4, .5, .4, 1.4, [3, 2, .5]);
    }
    if (q.z > P.z + 15) { q.it.used = false; q.it.m.visible = false; pads.splice(i, 1); }
  }
}
// the loop as a table over arc length: point, tangent, up (towards the centre) and side, in world space
function spLoopTab(s) {
  if (s.tab) return s.tab;
  const L = SPX.loop, zL = -s.dL, O = wpos(0, zL), f = wpos(0, zL - 1).sub(wpos(0, zL + 1)).normalize();
  const n0 = new THREE.Vector3(0, 1, 0).addScaledVector(f, -f.y).normalize(), sd = new THREE.Vector3().crossVectors(f, n0).normalize();
  const a = L.Lz / (2 * Math.PI), N = 240, ease = th => (th - Math.sin(th)) / (2 * Math.PI);
  const raw = th => O.clone().addScaledVector(f, a * th + L.R * Math.sin(th)).addScaledVector(n0, L.R * (1 - Math.cos(th))).addScaledVector(sd, L.W * ease(th));
  const E = wpos(0, -s.dE).sub(raw(2 * Math.PI));          // lands exactly on the way out
  const pts = [], ctr = [];
  for (let i = 0; i <= N; i++) { const th = i / N * 2 * Math.PI, e = ease(th); pts.push(raw(th).addScaledVector(E, e)); ctr.push(O.clone().addScaledVector(f, a * th).addScaledVector(n0, L.R).addScaledVector(sd, L.W * e).addScaledVector(E, e)); }
  const len = [0]; for (let i = 1; i <= N; i++) len.push(len[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const tan = pts.map((q, i) => pts[Math.min(N, i + 1)].clone().sub(pts[Math.max(0, i - 1)]).normalize());
  const up = pts.map((q, i) => { const v = ctr[i].clone().sub(q); v.addScaledVector(tan[i], -v.dot(tan[i])); return v.normalize(); });
  const side = tan.map((t, i) => new THREE.Vector3().crossVectors(t, up[i]).normalize());
  return s.tab = { pts, up, tan, side, len, total: len[N], N, O, f, n0, sd, mid: O.clone().addScaledVector(f, L.Lz / 2).addScaledVector(n0, L.R).addScaledVector(sd, L.W / 2) };
}
const _lq = new THREE.Vector3(), _lu = new THREE.Vector3(), _lt = new THREE.Vector3(), _ls = new THREE.Vector3(), _lm = new THREE.Matrix4();
function spLoopAt(T, dist) {      // -> _lq point, _lu up, _lt tangent, _ls side
  dist = clamp(dist, 0, T.total); let lo = 0, hi = T.N;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T.len[m] <= dist) lo = m; else hi = m; }
  const k = (dist - T.len[lo]) / Math.max(1e-6, T.len[hi] - T.len[lo]);
  _lq.lerpVectors(T.pts[lo], T.pts[hi], k); _lu.lerpVectors(T.up[lo], T.up[hi], k).normalize(); _lt.lerpVectors(T.tan[lo], T.tan[hi], k).normalize(); _ls.lerpVectors(T.side[lo], T.side[hi], k).normalize();
}
function spLoopPose(T, dist, lat, obj, h = 0) {
  spLoopAt(T, dist);
  obj.position.copy(_lq).addScaledVector(_ls, lat).addScaledVector(_lu, h);
  _lm.makeBasis(_ls, _lu, _lt.clone().negate()); obj.quaternion.setFromRotationMatrix(_lm);
}
// anyone riding the ground under a loop (thieves, the park keeper) goes round it too
function spLoopOverride(obj, lat, z, h = 0) {
  const s = spSlotAt(-z); if (!s || s.type !== 'loop' || -z < s.dL || -z > s.dE) return false;
  const T = spLoopTab(s); spLoopPose(T, (-z - s.dL) / SPX.loop.Lz * T.total, lat, obj, h); return true;
}
const loopMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .8, metalness: .05, side: THREE.DoubleSide });
const spLightMat = new THREE.PointsMaterial({ map: glowTex, size: .9, color: new THREE.Color().setRGB(3, 2.2, 1.1), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
function spStrip(T, list, i0, i1, a0, a1, h0, h1, col, nSide = 0) {     // a band along the loop from side offset a0 to a1 (h: height along up); smooth normals
  const c = new THREE.Color(col);
  for (let i = i0; i < i1; i++) for (const [j, k] of [[i, 0], [i + 1, 0], [i, 1], [i + 1, 0], [i + 1, 1], [i, 1]]) {
    const q = T.pts[j].clone().addScaledVector(T.side[j], k ? a1 : a0).addScaledVector(T.up[j], k ? h1 : h0), nv = nSide ? T.side[j].clone().multiplyScalar(nSide) : T.up[j];
    list.p.push(q.x, q.y, q.z); list.c.push(c.r, c.g, c.b); list.n.push(nv.x, nv.y, nv.z);
  }
}
function buildLoopVis(s) {
  const T = spLoopTab(s), g = new THREE.Group(), L = { p: [], c: [], n: [] }, hw = 4.4;
  spStrip(T, L, 0, T.N, -hw, hw, 0, 0, 0xdce8f7);                                        // icy deck
  for (const x of [-1.27, 1.27]) spStrip(T, L, 0, T.N, x - .07, x + .07, .02, .02, 0x7d9ccb);   // lane lines
  for (const sd of [-1, 1]) { spStrip(T, L, 0, T.N, sd * hw, sd * hw, 0, .55, 0xc23a2e, -sd); spStrip(T, L, 0, T.N, sd * hw, sd * (hw + .18), .55, .55, 0xf2f2f2); }   // red walls, white top
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(L.p, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(L.c, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(L.n, 3));
  const deck = new THREE.Mesh(geo, loopMat); deck.castShadow = true; g.add(deck);
  const lp = []; for (let i = 0; i <= T.N; i += 6) for (const sd of [-1, 1]) { const q = T.pts[i].clone().addScaledVector(T.side[i], sd * (hw + .1)).addScaledVector(T.up[i], .6); lp.push(q.x, q.y, q.z); }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3)); g.add(new THREE.Points(lg, spLightMat));
  // two timber towers outside both ways in and out, and a beam over the top of the loop
  const ti = T.N >> 1, top = T.pts[ti], parts = [], reach = SPX.loop.W / 2 + hw + 1.2, beamY = top.y + .5;
  for (const sd of [-1, 1]) {
    const q = top.clone().addScaledVector(T.side[ti], sd * reach), gyy = gY(q.x - cx(q.z), q.z), hgt = beamY - gyy;
    for (const dz of [-.9, .9]) parts.push(P_(new THREE.BoxGeometry(.35, hgt, .35), 0x5b3d24, q.x, gyy + hgt / 2, q.z + dz));
    for (let y = 2; y < hgt - 1; y += 2.6) parts.push(P_(new THREE.BoxGeometry(.2, .2, 2), 0x6b4a2e, q.x, gyy + y, q.z));
  }
  { const a = top.clone().addScaledVector(T.side[ti], -reach), b = top.clone().addScaledVector(T.side[ti], reach); a.y = b.y = beamY + .2;
    const bm = P_(new THREE.BoxGeometry(.4, .4, a.distanceTo(b)), 0x5b3d24); _M.lookAt(a, b, UP); _Q.setFromRotationMatrix(_M); _M.compose(_V.copy(a).add(b).multiplyScalar(.5), _Q, _S.set(1, 1, 1)); parts.push(bm.applyMatrix4(_M)); }
  const tw = new THREE.Mesh(merge(parts), vcMat); tw.castShadow = true; g.add(tw);
  // gifts round the loop
  const gm = new THREE.InstancedMesh(coinMesh.geometry, coinMesh.material, s.gifts.length); gm.frustumCulled = false; g.add(gm); g.userData.gifts = gm;
  scene.add(g); return g;
}
function buildHoppVis(s) {
  const g = new THREE.Group(), J = SPX.hopp, parts = [], wood = 0x6b4a2e, dark = 0x4a3220;
  for (let d = s.c0 - 1.2; d <= s.c1 + 1.2; d += 1.1) { const z = -d, q = wpos(0, z, -.07); parts.push(xf(P_(new THREE.BoxGeometry(2.7, .14, 1.0), (Math.round(d / 1.1) & 1) ? wood : 0x7a5636), 0, 0, 0, pathPitch(z), pathYaw(z), 0).translate(q.x, q.y, q.z)); }
  for (let d = s.c0 - 1; d <= s.c1 + 1; d += 2.4) for (const sd of [-1, 1]) {
    const z = -d, q = wpos(sd * 1.38, z, 0); parts.push(P_(new THREE.BoxGeometry(.14, 1.0, .14), dark, q.x, q.y + .5, z));
    const bot = gYT(sd * 1.2, z); if (q.y - bot > .6) parts.push(P_(new THREE.BoxGeometry(.3, q.y - bot, .3), dark, wpos(sd * 1.2, z).x, (q.y + bot) / 2, z));
    const z2 = z - 2.4, q2 = wpos(sd * 1.38, z2, 0), m = q.clone().add(q2).multiplyScalar(.5), ln = q.distanceTo(q2);
    for (const hh of [.95, .5]) { const b = P_(new THREE.BoxGeometry(.1, .1, ln), hh > .9 ? 0xe9eef7 : wood); _M.lookAt(q, q2, UP); _Q.setFromRotationMatrix(_M); _M.compose(_V.set(m.x, m.y + hh, m.z), _Q, _S.set(1, 1, 1)); parts.push(b.applyMatrix4(_M)); }
  }
  for (const u of [-4.3, -1.75, 1.75, 4.3]) { const z = -s.dLip, q = wpos(u, z); parts.push(flagProto.clone().translate(q.x, q.y, q.z)); }
  const m = new THREE.Mesh(merge(parts), vcMat); m.castShadow = m.receiveShadow = true; g.add(m);
  const ip = [];                                       // the frozen creek: a sheet of ice at the bottom
  for (let d = s.c0 + .6; d < s.c1 - .6; d += 1) for (const [dd, uu] of [[0, -1], [1, -1], [0, 1], [1, -1], [1, 1], [0, 1]]) { const z = -(d + dd), u = uu * 13; ip.push(cx(z) + u, cy(z) - J.depth + .25, z); }
  const ig = new THREE.BufferGeometry(); ig.setAttribute('position', new THREE.Float32BufferAttribute(ip, 3)); ig.computeVertexNormals();
  const ice = new THREE.Mesh(ig, creekIceMat); ice.receiveShadow = true; g.add(ice);
  scene.add(g); return g;
}
const creekIceMat = new THREE.MeshStandardMaterial({ color: 0x8fbce8, roughness: .12, metalness: .15, emissive: 0x0d2240, side: THREE.DoubleSide });
function buildPipeVis(s) {
  const g = new THREE.Group(), lp = [], H = SPX.hp;
  for (let d = s.lo + 4; d < s.hi - 4; d += 3) for (const sd of [-1, 1]) { const q = wpos(sd * (H.lip + .2), -d, .25); lp.push(q.x, q.y, q.z); }
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3)); g.add(new THREE.Points(lg, spLightMat));
  scene.add(g); return g;
}
function buildBobVis(s) {
  const g = new THREE.Group(), lp = [], B = SPX.bob, parts = [];
  for (let d = s.lo + 3; d < s.hi - 3; d += 2) for (const sd of [-1, 1]) {
    const z = -d, q = wpos(sd * (B.lip + .25), z, .2);
    parts.push(xf(P_(new THREE.BoxGeometry(.12, .4, 1.9), (Math.round(d / 2) & 1) ? 0xc8231c : 0xf2f2f2), 0, 0, 0, 0, pathYaw(z), 0).translate(q.x, q.y, q.z));   // red and white boards on the rim
    if (Math.round(d / 2) % 2 === 0) lp.push(q.x, q.y + .35, q.z);
  }
  { const z = -(s.lo + 2); for (const sd of [-1, 1]) { const q = wpos(sd * (B.lip + .6), z); parts.push(P_(new THREE.BoxGeometry(.3, 4.2, .3), 0x2a2a2e, q.x, q.y + 2.1, z)); }   // start gate
    const a = wpos(-(B.lip + .6), z, 4.3), b = wpos(B.lip + .6, z, 4.3), bm = P_(new THREE.BoxGeometry(a.distanceTo(b), .5, .3), 0xc8231c); bm.translate((a.x + b.x) / 2, (a.y + b.y) / 2, z); parts.push(bm);
    for (let k = 0; k <= 12; k++) { const q = a.clone().lerp(b, k / 12); lp.push(q.x, q.y + .35, q.z); } }
  const m = new THREE.Mesh(merge(parts), vcMat); m.castShadow = true; g.add(m);
  const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3)); g.add(new THREE.Points(lg, spLightMat));
  scene.add(g); return g;
}
const spVis = new Map();
function clearSPVis() { for (const g of spVis.values()) { scene.remove(g); g.traverse(o => { if (o.geometry && o.geometry !== coinMesh.geometry) o.geometry.dispose(); }); } spVis.clear(); }
function updateSP(dt) {
  if (!SP.on) return;
  const d = -P.z, n = Math.floor(d / SPX.every);
  for (const k of [n, n + 1]) { const s = spSlotG(k); if (!spVis.has(k) && s.lo - d < 330 && s.hi > d - 30) spVis.set(k, s.type === 'loop' ? buildLoopVis(s) : s.type === 'hopp' ? buildHoppVis(s) : s.type === 'bob' ? buildBobVis(s) : buildPipeVis(s)); }
  for (const [k, g] of spVis) { const s = spSlotG(k); if (s.hi < d - 60) { scene.remove(g); g.traverse(o => { if (o.geometry && o.geometry !== coinMesh.geometry) o.geometry.dispose(); }); spVis.delete(k); continue; }
    if (s.type === 'loop' && g.userData.gifts) {                // gifts round the loop: spin, picked up as you pass them in their lane
      const T = spLoopTab(s), gm = g.userData.gifts; s.got = s.got || new Set();
      s.gifts.forEach((q, i) => {
        const at = q.f * T.total;
        if (!s.got.has(i) && P.loop && P.loop.s === s && !P.loop.fall && Math.abs(P.loop.dist - at) < 1.3 && P.lane === q.lane) { s.got.add(i); G.gifts++; G.score += 10 * SAVE.lvl * G.zm; addTurbo(.022); buzz(4); sfx('gave'); }
        spLoopAt(T, at); _a.copy(_lq).addScaledVector(_ls, q.lane * 2.55).addScaledVector(_lu, s.got.has(i) ? -50 : .75);
        _cmx.compose(_a, _cq.setFromEuler(_ce.set(0, G.T * 2.6 + i, .2)), _cs); gm.setMatrixAt(i, _cmx);
      });
      gm.instanceMatrix.needsUpdate = true;
    }
  }
  // the speed gauge before the loop and the jump
  let sl = spSlotG(n); if (d > sl.hi) sl = spSlotG(n + 1); const el = $('spg');
  const show = state === 'play' && sl && (sl.type === 'loop' || sl.type === 'hopp') && d > sl.d0 - 15 && d < sl.gate;
  if (show) {
    const need = sl.type === 'loop' ? sl.need : sl.vClear, lo = need - 9, ok = P.speed >= need;
    $('spgF').style.width = clamp((P.speed - lo) / 11, 0, 1) * 100 + '%'; $('spgM').style.left = (9 / 11) * 100 + '%';
    const txt = ok ? 'NOK FART!' : sl.type === 'loop' ? 'FART TIL LOOPEN' : 'FART TIL HOPPET';
    if (el.dataset.t !== txt) { el.dataset.t = txt; $('spgT').textContent = txt; }
    el.classList.toggle('ok', ok);
  }
  el.classList.toggle('on', !!show);
}

/* ---- runaway reindeer teams: four reindeer (the stag model, galloping) + sleigh + our own Norwegian nisse ---- */
const teams = [], teamPool = [];
const lanternMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(3.2, 2.4, 1.2), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
const teamBeamMat = new THREE.MeshBasicMaterial({ map: glowTex, color: 0xffd9a0, transparent: true, opacity: .5, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
function makeSleigh() {
  const packed = PROP('sleigh'); if (packed) return new THREE.Mesh(packed, vcMat);
  const L = [], wood = 0x7a2a1e, trim = 0xd8b04a;
  L.push(P_(new THREE.BoxGeometry(1.5, .55, 2.8), wood, 0, .75, 0));
  L.push(P_(new THREE.BoxGeometry(1.5, .9, .25), wood, 0, 1.1, -1.3));                 // high back
  L.push(P_(new THREE.BoxGeometry(1.4, .7, .3), wood, 0, .95, 1.45, -.5));              // curved front
  L.push(P_(new THREE.BoxGeometry(1.56, .06, 2.9), trim, 0, 1.04, 0));
  for (const sd of [-1, 1]) {
    L.push(P_(new THREE.BoxGeometry(.08, .08, 3.4), 0x2a2a2e, sd * .62, .08, .1));
    L.push(P_(new THREE.CylinderGeometry(.18, .18, .08, 12, 1, false, 0, Math.PI), 0x2a2a2e, sd * .62, .2, 1.8, 0, 0, Math.PI / 2));
    for (const z of [-.9, .9]) L.push(P_(new THREE.BoxGeometry(.06, .5, .06), 0x2a2a2e, sd * .62, .35, z));
  }
  L.push(P_(new THREE.BoxGeometry(1.1, .5, .9), 0x3c6b3a, 0, 1.15, -.4));               // sack of gifts
  L.push(P_(new THREE.BoxGeometry(.5, .4, .5), 0xb3261e, .3, 1.5, -.3));
  L.push(P_(new THREE.BoxGeometry(.06, .9, .06), 0x2a2a2e, .7, 1.4, 1.5));              // lantern post
  return new THREE.Mesh(merge(L), vcMat);
}
function buildTeams(geo, map) {
  for (let i = 0; i < 4; i++) {
    const root = new THREE.Group(), uni = { uPh: { value: rand(0, 6) }, uAmp: { value: 1.5 }, uGal: { value: 1 } };
    const mat = new THREE.MeshStandardMaterial({ map, roughness: .85, metalness: 0, color: new THREE.Color(.82, .74, .66) }); rigStag(mat, uni);
    const dm = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }); rigStag(dm, uni);
    const deer = [];
    for (const [x, z] of [[-.55, -1.1], [.55, -1.1], [-.55, -4.4], [.55, -4.4]]) {
      const m = new THREE.Mesh(geo, mat); m.customDepthMaterial = dm; m.castShadow = true; m.scale.setScalar(2.0); m.position.set(x, 0, z); root.add(m); deer.push(m);
    }
    const sleigh = makeSleigh(); sleigh.castShadow = true; sleigh.position.set(0, 0, -10.2); root.add(sleigh);
    // reins: simple lines from each reindeer to the sleigh
    const pts = [];
    for (const [x, z] of [[-.55, -1.4], [.55, -1.4], [-.55, -4.7], [.55, -4.7]]) pts.push(x, 1.0, z, x * .8, .95, -8.6);
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    root.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x3a2214 })));
    // the nisse: grey and red knit, red cap, grey beard, sitting at the back facing you
    const nisse = makePerson({ model: 'nisse', pose: 'sit', w: 1.15, face: true, coat: 0x8d9198, coat2: 0xb3261e, hat: 0xb3261e, hat2: 0x8d9198, pants: 0x4a4a52, mitt: 0xb3261e, scale: 1 });
    if (!person_('nisse_sit')) nisse.root.add(new THREE.Mesh(merge([P_(new THREE.SphereGeometry(.2, 10, 8), 0xc9ccd2, 0, .84, -.12, 0, 0, 0, 1, 1.15, .8), P_(new THREE.ConeGeometry(.2, .45, 12), 0xb3261e, 0, 1.3, .05, -.35)]), vcMat));
    nisse.root.position.set(0, .82, -10.6); nisse.root.rotation.y = Math.PI; root.add(nisse.root);
    const lamp = new THREE.Sprite(lanternMat); lamp.position.set(.7, 1.9, -8.7); lamp.scale.setScalar(.9); root.add(lamp);
    const beam = new THREE.Mesh(new THREE.PlaneGeometry(3, 12).rotateX(-Math.PI / 2).translate(0, .06, 5), teamBeamMat); root.add(beam);   // lantern light on the snow ahead
    root.visible = false; scene.add(root);
    teamPool.push({ root, uni, deer, nisse, used: false });
  }
}
function spawnTeam(lane, z, intro) {
  const it = teamPool.find(x => !x.used); if (!it) return;
  it.used = true; it.root.visible = true;
  teams.push({ it, lane, z, z0: z, intro, active: false, cracked: false, hit: false, nap: false, thanked: false, seenT: undefined });
}
function freeTeams() { teams.splice(0).forEach(t => { t.it.used = false; t.it.root.visible = false; }); $('bell').classList.remove('on'); }
function firecracker(t) {            // a thief drops a firecracker behind him in the lane: small spark and a bang
  let r = null, best = 1e9;
  for (const q of runners) if (q.active && q.state === 'ride') { const d = Math.abs(q.lat - laneU(t.lane, q.z)); if (d < best) { best = d; r = q; } }
  const z = r ? r.z + 1.5 : P.z - 45, p = wpos(laneU(t.lane, z), z, .3);
  if (r) r.person.arms[1].rotation.x = -2;
  fx.burst(p, 26, 3.5, .45, .35, 2.5, [3.2, 2.2, .6]); fx.burst(p, 10, 1.5, .25, .6, 1, [3.2, 3, 2.5]);
  sfx('bang');
}
/* ================================================================
   Nissen's visit: in the race and the free run he comes down from the sky with his reindeer (the same team and our own nisse),
   rides ahead of you for a while and drops red parcels with golden ribbons. They are rare, and the ones you catch are kept
   and counted across every course. Added while you ride; it uses no part of the seeded course.
================================================================ */
const SANTA = { at: 220, ahead: 12.5, surge: 3.5, sink: .235, weave: 8.4, narrow: 4.6, wave: .088, hop: .057, fly: 1.5, over: 1.35, react: 1.15, size: 1.15, parcels: 6, every: .85, arrive: 2.4, leave: 2.8, score: 250 };
const santa = { phase: '', t: 0, it: null, side: 1, u: 0, a: 0, h: 0, left: 0, next: 0, done: false, parcels: [], pool: null, caught: 0, bell: 0 };
const nisseStore = () => store.get('sj_nisse', { n: 0, courses: {} });
function makeParcel() {
  const g = new THREE.Group(), box = merge([
    P_(new THREE.BoxGeometry(.72, .56, .72), 0xb3171c, 0, .28, 0), P_(new THREE.BoxGeometry(.76, .13, .76), 0xe9b93a, 0, .56, 0),
    P_(new THREE.BoxGeometry(.15, .58, .75), 0xf4cd55, 0, .29, 0), P_(new THREE.BoxGeometry(.75, .58, .15), 0xf4cd55, 0, .29, 0),
    P_(new THREE.TorusGeometry(.14, .05, 6, 12), 0xf4cd55, -.13, .72, 0, 0, .5, .5), P_(new THREE.TorusGeometry(.14, .05, 6, 12), 0xf4cd55, .13, .72, 0, 0, -.5, -.5)]);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .38, metalness: .15, emissive: 0xff8a20, emissiveIntensity: .28 });
  const m = new THREE.Mesh(box, mat); m.castShadow = true; g.add(m);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(2.6, 1.8, .6), transparent: true, opacity: .55, blending: THREE.AdditiveBlending, depthWrite: false }));
  halo.position.y = .4; halo.scale.setScalar(2.3); g.add(halo);
  g.visible = false; scene.add(g);
  return { g, m, halo, used: false };
}
/* The team is not one stiff block: every reindeer, the sleigh and the nisse follow the same path through the air and over the snow,
   the front pair first. So it bends through the turns, rises and dips, and the sleigh runs exactly where the reindeer went. */
const SANTA_DEER = [[-.55, 9.1], [.55, 9.1], [-.55, 5.8], [.55, 5.8]];   // [sideways, metres in front of the sleigh]
const _sq = new THREE.Quaternion(), _sq2 = new THREE.Quaternion(), _se = new THREE.Euler(), _sp = new THREE.Vector3(), _sf = new THREE.Vector3(), _sb = new THREE.Vector3();
/* where the path is at distance m down the course */
function santaPoint(m, out) {
  const z = -m, W = camera.aspect < .8 ? SANTA.narrow : SANTA.weave, room = halfW(z) + 1.5;
  let u = clamp((santa.mid || 0) + freeLine(z) * .3 + W * Math.sin(m * SANTA.wave + santa.ph), -room, room);   // wide sweeps, out over the edge and back, so you see him from the side
  // some stretches the runners are on the snow, some he flies
  let h = .1 + SANTA.fly * Math.pow(Math.max(0, Math.sin(m * SANTA.hop + santa.ph * 2)), 1.6);
  h += SANTA.over * Math.exp(-(((u - P.lat) / 2.3) ** 2));   // across your line he lifts, so you can see under him
  h += Math.max(0, Math.abs(u) - (halfW(z) - 2)) * .75;     // out by the edge he is up in the air, clear of walls and banks
  const lead = m + P.z;                                      // never so far under you that the brow of a drop hides him
  h = Math.max(h, gY(P.lat, P.z) + P.h - lead * SANTA.sink - gY(u, z));
  if (santa.phase === 'arrive') { const k = clamp(santa.t / SANTA.arrive, 0, 1), left = 1 - k * k * (3 - 2 * k); u += santa.side * 18 * left; h += CFG.santaBelow ? -left * 7 : left * Math.max(4, 21 - (lead - santa.a) * .6); }
  else if (santa.phase === 'leave') { const k = clamp(santa.t / SANTA.leave, 0, 1); u += santa.side * 14 * k * k; h += k * k * (22 + (lead - santa.a) * 2.2); }
  return out.set(cx(z) + u, gY(u, z) + h, z);
}
/* a part of the team: ahead = metres in front of the sleigh, side and up in its own frame. Faces the way the path goes, leaning into turns */
function santaPose(obj, ahead, side, up, turn = 0) {
  const k = SANTA.size, m = -P.z + santa.a + ahead * k;
  santaPoint(m, _sp); santaPoint(m + 1.6, _sf); santaPoint(m - 1.6, _sb);
  const dx = _sf.x - _sb.x, dy = _sf.y - _sb.y, dz = _sf.z - _sb.z;
  const bend = (_sf.x - 2 * _sp.x + _sb.x) / 2.56;
  _se.set(-Math.atan2(dy, Math.hypot(dx, dz)), Math.atan2(dx, dz), clamp(bend * 6, -.42, .42), 'YXZ'); _sq.setFromEuler(_se);
  obj.position.set(side * k, up * k, 0).applyQuaternion(_sq).add(_sp);
  obj.quaternion.copy(_sq); if (turn) obj.quaternion.multiply(_sq2.setFromAxisAngle(UP, turn));
}
/* the small things that make him feel real. They are put on when he comes and taken off again when he leaves,
   so the same team is unchanged in the chase. Each reindeer gets its own legs, so they do not gallop in step. */
const SANTA_REIN = 9;   // pieces in each rein, so it can hang in a curve
let santaGear = null;
function makeSantaGear(it) {
  const G_ = { mats: [], collars: [] }, map = it.deer[0].material.map, colour = it.deer[0].material.color;
  const gold = new THREE.MeshStandardMaterial({ color: 0xf2c14a, roughness: .25, metalness: .8, emissive: 0x7a4a08, emissiveIntensity: .8 }), leather = new THREE.MeshStandardMaterial({ color: 0x9a1b16, roughness: .55 });
  for (let i = 0; i < 4; i++) {
    const uni = { uPh: { value: i * 1.9 }, uAmp: { value: 1.5 }, uGal: { value: 1 } };
    const mat = new THREE.MeshStandardMaterial({ map, roughness: .85, metalness: 0, color: colour.clone() }); rigStag(mat, uni);
    const dm = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }); rigStag(dm, uni);
    G_.mats.push({ uni, mat, dm, bob: 0 });
    // a red collar with brass bells (in the reindeer's own measure: it is one unit tall)
    const c = new THREE.Group(), band = new THREE.Mesh(new THREE.TorusGeometry(.105, .018, 6, 20), leather); c.add(band);
    for (let k = 0; k < 7; k++) { const a = Math.PI * (1.08 + .84 * k / 6), bell = new THREE.Mesh(new THREE.SphereGeometry(.022, 7, 6), gold); bell.position.set(Math.cos(a) * .108, Math.sin(a) * .108, .012); c.add(bell); }
    c.position.set(0, .54, .17); c.rotation.x = -.75; G_.collars.push(c);
  }
  const reins = new THREE.BufferGeometry(); reins.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4 * 2 * SANTA_REIN * 2 * 3), 3));
  G_.reins = new THREE.LineSegments(reins, new THREE.LineBasicMaterial({ color: 0x5a1c12 })); G_.reins.frustumCulled = false;
  // the lantern's warm light on the snow under him, and soft shadows that shrink as he climbs
  G_.pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: glowTex, color: 0xffb45a, transparent: true, opacity: .5, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 }));
  G_.shadows = [0, 5.8, 9.1].map(() => { const m = new THREE.Mesh(blobGeo, blobMat); m.frustumCulled = false; return m; });
  G_.all = [G_.reins, G_.pool, ...G_.shadows]; for (const o of G_.all) { o.visible = false; scene.add(o); }
  return G_;
}
function santaTake(it) {   // remember how the team is put together, and let its parts move on their own
  if (!santaGear) santaGear = makeSantaGear(it);
  const kids = it.root.children, lines = kids.find(c => c.isLineSegments), beam = kids.find(c => c.isMesh && c.material === teamBeamMat);
  it.root.position.set(0, 0, 0); it.root.rotation.set(0, 0, 0); it.root.scale.setScalar(1);
  it.keep = { parts: kids.map(c => [c, c.position.clone(), c.quaternion.clone(), c.scale.clone(), c.frustumCulled]), deer: it.deer.map(d => [d.material, d.customDepthMaterial]), lines, beam, sleigh: kids[4], lamp: kids.find(c => c.isSprite) };
  for (const c of kids) { c.scale.multiplyScalar(SANTA.size); c.frustumCulled = false; }
  lines.visible = false; beam.visible = false;
  it.deer.forEach((d, i) => { d.material = santaGear.mats[i].mat; d.customDepthMaterial = santaGear.mats[i].dm; d.add(santaGear.collars[i]); });
  for (const o of santaGear.all) o.visible = true;
}
function santaRelease() {
  const it = santa.it; if (!it) return;
  window.NisseLyd?.stop();
  if (it.keep) {
    it.deer.forEach((d, i) => { d.remove(santaGear.collars[i]); [d.material, d.customDepthMaterial] = it.keep.deer[i]; });
    for (const [c, p, q, sc, cull] of it.keep.parts) { c.position.copy(p); c.quaternion.copy(q); c.scale.copy(sc); c.frustumCulled = cull; }
    it.keep.lines.visible = true; it.keep.beam.visible = true; for (const o of santaGear.all) o.visible = false; it.keep = null;
  }
  it.used = false; it.root.visible = false; santa.it = null;
}
const _sv = new THREE.Vector3(), _sw = new THREE.Vector3();
const santaGround = v => v.y - gY(v.x - cx(v.z), v.z);   // how far a point is above the snow
function santaMove(dt) {
  const it = santa.it, K = it.keep, K_ = santaGear, t = G.T, k = SANTA.size;
  // ---- the reindeer: each in its own stride; long and calm in the air, quick and hard on the snow
  it.deer.forEach((d, i) => {
    const m = K_.mats[i];
    santaPose(d, SANTA_DEER[i][1] + .22 * Math.sin(t * 2.3 + i * 2.1), SANTA_DEER[i][0] + .06 * Math.sin(t * 1.7 + i), 0);
    const high = santaGround(d.position), snow = high < .35;
    m.uni.uPh.value += dt * (snow ? 17 : 9.5) * (1 + .06 * Math.sin(i * 3.7)); m.uni.uAmp.value = damp(m.uni.uAmp.value, snow ? 1.65 : 1.15, 5, dt);
    m.bob = damp(m.bob, snow ? .17 : .07, 6, dt);
    const ph = m.uni.uPh.value * .5;
    d.position.y += Math.abs(Math.sin(ph)) * m.bob; d.rotateX(Math.sin(ph * 2 + .7) * (snow ? .075 : .045));
    d.updateMatrixWorld(true);
    // frosty breath, in puffs
    if (Math.sin(t * 5.2 + i * 1.9) > .93 && Math.random() < dt * 40) { d.localToWorld(_sv.set(0, .6, .39)); for (let n = 0; n < 3; n++) fx.emit(_sv.x, _sv.y, _sv.z, rand(-.35, .35), rand(.05, .55), -P.speed * rand(.84, .96), rand(.3, .55), rand(.09, .17), .5); }
    if (snow && Math.random() < dt * 20) fx.emit(d.position.x + rand(-.3, .3), d.position.y + .08, d.position.z + rand(-.2, .5), rand(-1.4, 1.4), rand(1, 2.8), -P.speed * rand(.4, .65), rand(.25, .5), rand(.1, .24), .85);
  });
  // ---- the sleigh: it swings a little behind the turns and rocks on its runners
  santaPose(K.sleigh, 0, 0, 0);
  const lean = _se.setFromQuaternion(K.sleigh.quaternion, 'YXZ').z;
  santa.swayV = (santa.swayV || 0) + ((lean - (santa.sway || 0)) * 38 - (santa.swayV || 0) * 4.5) * dt; santa.sway = (santa.sway || 0) + santa.swayV * dt;
  const high = santaGround(K.sleigh.position), down = high < .4;
  K.sleigh.rotateZ(clamp(santa.sway - lean, -.2, .2) + Math.sin(t * 6.3) * .018); K.sleigh.rotateX(Math.sin(t * 4.1) * .02);
  K.sleigh.position.y += Math.sin(t * 7.7) * (down ? .035 : .02) + (down ? 0 : Math.sin(t * 2.4) * .09);
  if (down && santa.wasUp && santa.phase === 'ride') {   // the runners meet the snow
    for (const sd of [-1, 1]) fx.burst(_sv.set(K.sleigh.position.x + sd * .8, K.sleigh.position.y + .15, K.sleigh.position.z + .6), 22, 3.6, .75, .42, 2);
    sfx('land');
  }
  santa.wasUp = high > .8 ? true : down ? false : santa.wasUp;
  K.sleigh.updateMatrixWorld(true);
  // ---- the nisse: winds up and throws each parcel back to you, turning so you see his face; waves when he goes
  const mine = P.lat + cx(P.z) < K.sleigh.position.x ? -1 : 1, wind = santa.phase === 'ride' && santa.left > 0 && santa.next < .4 ? 1 - Math.max(0, santa.next) / .4 : 0;
  const after = santa.phase === 'ride' && santa.next > SANTA.every - .28 ? 1 - (SANTA.every - santa.next) / .28 : 0, wave = santa.phase === 'leave' || (santa.phase === 'arrive' && santa.t > SANTA.arrive * .55);
  const face = wave ? 2.5 : Math.max(wind, after) * 2.15 + (1 - Math.max(wind, after)) * (.45 + .35 * Math.sin(t * .9));
  santa.face = damp(santa.face === undefined ? .4 : santa.face, face * mine, 9, dt);
  santaPose(it.nisse.root, -.4, 0, .82 + Math.sin(t * 7.7 + 1) * .02, Math.PI + santa.face);
  const arm = it.nisse.arms;
  arm[0].rotation.x = wave ? -2.75 + Math.sin(t * 11) * .22 : -1.35 + Math.sin(t * 3) * .1; arm[0].rotation.z = wave ? Math.sin(t * 11) * .38 : 0;   // the reins in one hand, or waving
  arm[1].rotation.x = damp(arm[1].rotation.x, wind > 0 ? -3.35 : after > 0 ? -.7 : -1.5, wind > 0 || after > 0 ? 17 : 6, dt);
  it.nisse.root.updateMatrixWorld(true);
  santaPose(K.lamp, 1.5, .7 + Math.sin(t * 3.4) * .06, 1.9 + Math.sin(t * 6.8) * .025); K.lamp.scale.setScalar(k * (.9 + .09 * Math.sin(t * 13) * Math.sin(t * 5.3)));
  // ---- reins hanging in curves from each collar back to the sleigh, with a little flutter
  const a = K_.reins.geometry.attributes.position; let n = 0;
  santaPoint(-P.z + santa.a + 1.9 * k, _sw);
  it.deer.forEach((d, i) => {
    d.localToWorld(_sv.set(0, .52, .13)); const x1 = _sv.x, y1 = _sv.y, z1 = _sv.z, x2 = _sw.x + SANTA_DEER[i][0] * .55, y2 = K.sleigh.position.y + 1.15, z2 = _sw.z;
    for (const off of [0, .022]) for (let s_ = 0; s_ < SANTA_REIN; s_++) for (const e of [s_, s_ + 1]) {
      const u = e / SANTA_REIN, sag = Math.sin(Math.PI * u) * (.42 + .07 * Math.sin(t * 8 + i + u * 5));
      a.setXYZ(n++, lerp(x1, x2, u), lerp(y1, y2, u) - sag + off, lerp(z1, z2, u));
    }
  });
  a.needsUpdate = true;
  // ---- light and shadow on the snow
  const sx = K.sleigh.position.x - cx(K.sleigh.position.z), sz = K.sleigh.position.z;
  wpos(sx, sz, .09, K_.pool.position); K_.pool.rotation.set(pathPitch(sz), pathYaw(sz), 0, 'YXZ'); K_.pool.scale.setScalar(6 + high * .9); K_.pool.material.opacity = clamp(.62 - high * .055, 0, .62);
  [K.sleigh, it.deer[2], it.deer[0]].forEach((part, i) => {
    const px = i ? (part.position.x + it.deer[i === 1 ? 3 : 1].position.x) / 2 : part.position.x, pz = part.position.z, h_ = Math.max(0, santaGround(part.position)), f = clamp(1 - h_ / 9, 0, 1), m = K_.shadows[i];
    wpos(px - cx(pz), pz, .05, m.position); m.rotation.set(pathPitch(pz), pathYaw(pz), 0, 'YXZ'); m.scale.set((i ? 2.4 : 2.2) * f, 1, (i ? 2.2 : 3.4) * f);
  });
}
function santaReset() {
  santaRelease();
  for (const p of santa.parcels) { p.o.used = false; p.o.g.visible = false; }
  santa.parcels.length = 0; Object.assign(santa, { phase: '', t: 0, done: false, caught: 0, mid: 0, sway: 0, swayV: 0, face: undefined, wasUp: false });
}
function santaCall() {
  const it = teamPool.find(x => !x.used); if (!it) return false;   // the reindeer have not arrived yet
  it.used = true; it.root.visible = true;
  Object.assign(santa, { it, phase: 'arrive', t: 0, mid: P.lat * .4, sway: 0, swayV: 0, face: undefined, wasUp: false, side: P.lat > 0 ? -1 : 1, left: SANTA.parcels, next: .5, done: true, bell: 0 });
  santa.a = 62; santa.ph = Math.random() * 6.28; santaTake(it);
  if (CFG.santaBelow) santa.side = -Math.sign(tsWall(-P.z + 50)) || santa.side;   // he comes up from below, out over the drop
  santa.laughed = 0; santa.snort = 3.4;
  banner('NISSEN KOMMER!', 'Plukk pakkene han mister'); sfx('bell'); buzz([20, 60, 20, 60, 40]);
  return true;
}
// his sounds: bells, runners and hooves follow how near he is (and go quiet when he flies); he laughs, and the reindeer snort
function santaSound(dt) {
  const L = window.NisseLyd; if (!L || !santa.it || !santa.it.keep) return;
  const s = santa.it.keep.sleigh, pan = clamp((s.position.x - camera.position.x) / 14, -.75, .75);
  const near = clamp(1 - (santa.a - SANTA.ahead - 3) / 44, 0, 1) * (santa.phase === 'leave' ? 1 - clamp(santa.t / SANTA.leave, 0, 1) : 1);
  L.ride(near, clamp(1 - (santaGround(s.position) - .45) / 3, .15, 1), pan);   // 1 on the snow, fading the higher he flies
  if (!santa.laughed && santa.phase === 'arrive' && santa.t > 1.1) { santa.laughed = 1; L.once('hoho', .75, pan); }
  if (santa.laughed === 1 && santa.phase === 'leave') { santa.laughed = 2; L.once('hoho', .9, pan); }
  if (santa.phase === 'ride' && (santa.snort -= dt) <= 0) { santa.snort = rand(2.8, 4.6); L.once('prust', .5 + .5 * near, pan); }
}
function rideSound(dt) {   // wind and runners follow your speed; the runners go quiet in the air, and a hard turn sprays snow
  const L = window.NisseLyd; if (!L) return;
  const ground = P.air || P.loop || P.h > .35 ? 0 : 1;
  L.who = HERO.on ? HERO.id : null;
  if (P.air && P.airT > .75 && !P.flew) { P.flew = true; L.cry('woho', 0, .75); } else if (!P.air) P.flew = false;   // a long flight
  const speed = clamp((P.speed - 6) / 23, 0, 1);
  L.drive(speed, ground, clamp((Math.abs(P.latV || 0) - 3.5) / 7, 0, 1));
  let pb = null, near = 1e9;
  for (const g of groomers) { const dz = P.z - g.z; if (g.free && dz > -12 && Math.abs(dz) < near) { near = Math.abs(dz); pb = g; } }
  if (pb) L.diesel(clamp(1 - (near - 6) / 70, 0, 1), clamp((pb.u - P.lat) / 8, -.8, .8)); else L.diesel(0);
  let th = null, far = 1e9;   // the thieves' engines: louder as they close in, higher coming towards you and lower going away
  for (const t of fight.thieves) { const dist = Math.hypot(t.u - P.lat, t.ahead); if (dist < far) { far = dist; th = t; } }
  if (th) {
    const going = th.snd === undefined ? 0 : (far - th.snd) / Math.max(dt, 1e-3); th.snd = far; th.sndV = damp(th.sndV || 0, going, 4, dt);
    L.motor(clamp(1 - (far - 5) / 28, .1, 1), clamp((th.u - P.lat) / 8, -.85, .85), clamp(1 - th.sndV * .012, .84, 1.16) * (th.hit ? Math.max(.6, 1 - th.spin * .3) : 1));
  } else L.motor(0);
  L.music({ level: LV.id, speed, boost: P.boostT > 0, air: P.air && P.airT > .3, finish: !!fin, santa: !!santa.it, dt });
}
function santaDrop() {
  if (!santa.pool) santa.pool = Array.from({ length: SANTA.parcels + 2 }, makeParcel);
  const o = santa.pool.find(q => !q.used); if (!o) return;
  santa.it.nisse.arms[1].localToWorld(_sp.set(0, -.34, 0));
  const z0 = _sp.z, z = P.z - Math.max(santa.a + 4, P.speed * SANTA.react), room = halfW(z) - 1.6;
  const from = _sp.x - cx(z0), high = Math.max(.3, _sp.y - gY(from, z0)), u = clamp(P.lat + rand(-3.4, 3.4), -room, room);   // always within reach from where you are
  o.used = true; o.g.visible = true;
  const h0 = high;
  santa.parcels.push({ o, u0: from, u, z0, z, h0, t: 0, fall: clamp(.3 + h0 * .05, .35, .55), spin: rand(0, 6) });
  sfx('pickup'); fx.burst(wpos(from, z0, h0), 14, 2.4, .6, .3, 1.5, [3, 2.2, .7]);
}
function santaCatch(c) {
  const st = nisseStore(), name = RACE ? (CFG.n ? 'Julekalenderen' : CFG.name || ({ park: 'Parken', tirol: 'Tirol' })[LV.id] || LV.id) : 'Fri kjøring';
  st.n++; st.courses[name] = (st.courses[name] || 0) + 1; store.set('sj_nisse', st); santa.caught++;
  addScore(SANTA.score, wpos(P.lat, P.z - 4, 2.8), 'NISSEPAKKE! ' + santa.caught, 'gold'); raceBoost(2); addTurbo(.08);
  fx.burst(wpos(c.u, c.z, .9), 18, 4, .6, .3, 2, [3.2, 2.3, .7]); sfx('nissegave'); window.NisseLyd?.cry('latter', .7, .35); buzz([15, 30, 15]);
}
function updateSanta(dt) {
  if (!FREE || PICK) { if (santa.phase || santa.parcels.length) santaReset(); return; }
  if (state !== 'play') return;
  window.NisseLyd?.alive();
  rideSound(dt);
  const d = -P.z, end = RACE ? RACE_LEN : 1e9;
  if (!santa.done && d > (CFG.santaAt || SANTA.at) && d < end - 420 && (!RACE || (RC.count <= 0 && !RC.done))) santaCall();
  if (santa.it) {
    santa.t += dt;
    const it = santa.it, ease = k => k * k * (3 - 2 * k);
    if (santa.phase === 'arrive') {   // down out of the sky, from far ahead and off to one side
      santa.a = lerp(62, SANTA.ahead, ease(clamp(santa.t / SANTA.arrive, 0, 1))); santa.mid = P.lat * .4;
      if (santa.t >= SANTA.arrive) { santa.phase = 'ride'; santa.t = 0; santaPoint(-P.z + santa.a, _sp); fx.burst(_sp, 60, 7, 1, .8, 3); }
    } else if (santa.phase === 'ride') {   // he surges ahead and drops back while he sweeps from side to side down the course
      santa.a = damp(santa.a, SANTA.ahead + SANTA.surge * Math.sin(santa.t * .85), 2, dt); santa.mid = damp(santa.mid || 0, P.lat * .4, 1.2, dt);   // he keeps you company
      santa.next -= dt;
      if (santa.left > 0 && santa.next <= 0 && !P.air && !P.hj && !nearJump(d + santa.a, 14, 62)) { santaDrop(); santa.left--; santa.next = SANTA.every; }
      if ((santa.left <= 0 && santa.next < -.8) || santa.t > 13 || (RACE && (RC.done || d > end - 150))) { santa.phase = 'leave'; santa.t = 0; sfx('bell'); say(o => { santaPoint(-P.z + santa.a, o); o.y += 3; return o; }, 'God jul!', 1.8, santa, true); }
    } else {
      const k = clamp(santa.t / SANTA.leave, 0, 1);
      santa.a += dt * (5 + 26 * k);
      if (k >= 1) { santaRelease(); santa.phase = ''; }
    }
    if (santa.it) {
      santaMove(dt); santaSound(dt);
      santaPoint(-P.z + santa.a - 1.8, _sp);   // golden dust off the back of the sleigh, and snow when the runners are down
      if (Math.random() < dt * 34) fx.emit(_sp.x + rand(-.6, .6), _sp.y + rand(.1, .5), _sp.z, rand(-.8, .8), rand(-.1, 1), -P.speed * rand(.5, .8), rand(.35, .8), rand(.08, .16), 1, 3.4, 2.4, .8);
      const onSnow = _sp.y - gY(_sp.x - cx(_sp.z), _sp.z) < .45;
      if (onSnow && santa.phase === 'ride') for (const sd of [-1, 1]) if (Math.random() < dt * 30) fx.emit(_sp.x + sd * .8, _sp.y + .05, _sp.z, sd * rand(1, 3), rand(1, 2.6), -P.speed * rand(.45, .7), rand(.3, .55), rand(.16, .32), .85);
      if ((santa.bell -= dt) <= 0) { santa.bell = 1.9; if (santa.phase === 'ride') sfx('bell'); }
    }
  }
  for (let i = santa.parcels.length - 1; i >= 0; i--) {
    const c = santa.parcels[i]; c.t += dt;
    const k = clamp(c.t / c.fall, 0, 1), u = lerp(c.u0, c.u, k), since = c.t - c.fall;
    const h = lerp(c.h0, .06, k) + Math.sin(Math.PI * k) * .9 + (since > 0 ? (since < .3 ? Math.sin(Math.PI * since / .3) * .38 : Math.abs(Math.sin(G.T * 3.2 + c.spin)) * .09) : 0);
    if (since > 0 && !c.landed) { c.landed = true; fx.burst(wpos(c.u, c.z, .12), 14, 2.4, .5, .3, 1.5); }
    const cz_ = lerp(c.z0, c.z, k);
    placeOnPath(c.o.g, u, cz_, h); c.o.m.rotation.y = c.spin + G.T * 1.7; c.o.m.rotation.x = k < 1 ? k * Math.PI * 2 : 0; c.o.halo.material.opacity = .45 + .2 * Math.sin(G.T * 7 + c.spin);
    if (Math.random() < dt * 9) { wpos(u + rand(-.5, .5), cz_, h + rand(.3, 1.1), _a); fx.emit(_a.x, _a.y, _a.z, 0, rand(.4, 1.1), 0, .5, .1, 1, 3.4, 2.5, .9); }
    const gone = () => { c.o.used = false; c.o.g.visible = false; santa.parcels.splice(i, 1); };
    if (k >= 1 && Math.abs(c.z - P.z) < 1.5 && Math.abs(c.u - P.lat) < 1.35 && P.h < 2.2) { santaCatch(c); gone(); continue; }
    if (c.z > P.z + 9) gone();
  }
}
function updateTeams(dt) {
  const f = PHYS.REINDEER_SPEED_FACTOR, W = innerWidth;
  let bellLane = null, bellZ = 0;
  for (let i = teams.length - 1; i >= 0; i--) {
    const t = teams[i], dz = P.z - t.z;
    if (state === 'play' && dz < PHYS.teamStart) t.active = true;
    if (t.active && state !== 'title') t.z += f * Math.max(8, P.speed) * dt;
    t.it.uni.uPh.value += dt * 15;
    t.it.nisse.arms[0].rotation.x = -2.2 + Math.sin(G.T * 9) * .6; t.it.nisse.arms[1].rotation.x = -2.2 + Math.cos(G.T * 9) * .6;
    placeOnPath(t.it.root, laneU(t.lane, t.z), t.z, Math.abs(Math.sin(t.it.uni.uPh.value * .5)) * .05);
    markSeen(t);
    if (state === 'play') {
      const ttv = (dz - PHYS.sight) / Math.max(8, P.speed * (1 + f)), warn = t.intro ? GRAM.rWarnIntro : GRAM.rWarn;
      if (!t.cracked && ttv <= warn + GRAM.crackerLead) { t.cracked = true; firecracker(t); }
      if (ttv <= warn && dz > 12 && (bellLane === null || t.z > bellZ)) { bellLane = t.lane; bellZ = t.z; if (!t.rang) { t.rang = true; sfx('bell'); } }
      if (!t.hit && teamHits(t, pState())) {
        t.hit = true;
        if (G.turboT <= 0 && P.inv <= 0 && P.rocketT <= 0) { P.spinT = .6; crashPlayer({ u: laneU(t.lane, t.z), seenT: t.seenT }, 'reinsdyrspann'); }
      }
      // grab a gift from the sleigh when it passes close beside you
      if (!t.nap && !t.hit && t.z - 9 > P.z && Math.abs(t.lane - P.lane) === 1 && P.h < 2.6) {
        t.nap = true; G.nappet = (G.nappet || 0) + 1; G.lastNear = 'NAPPET!';
        pop('NAPPET!', wpos(P.lat, P.z - 3, 2.4), 'gold'); spawnPickup('gift', laneU(P.lane, P.z - 2.5), P.z - 2.5);
      }
      if (!t.thanked && t.z - PHYS.teamLen > P.z + 2) { t.thanked = true; say(o => wpos(laneU(t.lane, t.z), t.z - 10.5, 2.4, o), 'Takk! Ta dem!', 1.6, t, true); }
    }
    if (t.z - PHYS.teamLen > P.z + 30 || (state === 'title' && dz < -20)) { t.it.used = false; t.it.root.visible = false; teams.splice(i, 1); }
  }
  const bell = $('bell');
  if (bellLane !== null) { wpos(laneU(bellLane, P.z - 40), P.z - 40, 1, _a).project(camera); bell.style.left = clamp((_a.x * .5 + .5) * W, 40, W - 40) + 'px'; bell.classList.add('on'); }
  else bell.classList.remove('on');
}
/* ---- oncoming piste bashers in the races: at fixed places on each course, so that times can still be compared.
   They grind slowly up the course with their lights on, just beside the fast line, and never where you could not get round:
   not by a jump or a steep drop, not in a narrow stretch, not in a gate and not near the finish ---- */
const ONCOMING = { first: 360, every: 330, speed: 6.5, lead: 105, side: 2.1, half: 6.8, travel: 30 };
const oncoming = { next: ONCOMING.first, k: 0, made: 0 };
function oncomingReset() { Object.assign(oncoming, { next: CFG.groomAt ? CFG.groomAt[0] : ONCOMING.first, k: 0, made: 0 }); }
const tsGroomZone = d => LV.id === 'trollstigen' && (CFG.groomAt || []).some(a => d > a - 42 && d < a + 10);   // stretches kept free for the piste bashers
function oncomingSpot(at, side) {   // the sideways place for one starting at "at" metres, or null if it cannot drive there
  if (tsMode() && (CFG.groomAt || []).includes(at)) return side * (halfW(-(at - 15)) - 2);   // its own free stretch: it keeps well to one side
  if (at > RACE_LEN - 130) return null;
  for (let d = at - ONCOMING.travel; d <= at + 6; d += 3) if (halfW(-d) < (tsMode() ? 5.6 : ONCOMING.half) || nearJump(d, 20, 45) || spSlotAt(d) || (flMode() && Math.abs(d - FL_BRIDGE) < 30) || (tsMode() && (tsNearBridge(d, 45) || tsBendy(d, 4)))) return null;
  const meet = at - ONCOMING.travel * .5;
  for (let d = meet - 8; d <= meet + 10; d += 3) if (nearHeng(d)) return null;   // never just over a brow, where you could not see it in time
  const room = halfW(-meet) - 1.9, u = clamp(freeLine(-meet) + side * ONCOMING.side, -room, room);
  for (const c of chunks) {
    for (const g of c.gates) if (-g.z > at - ONCOMING.travel - 4 && -g.z < at + 8 && Math.abs(u - g.u) < g.w / 2 + 1.5) return null;
    for (const o of c.colliders) if (-o.z > at - ONCOMING.travel && -o.z < at + 5 && Math.abs(u - o.u) < (o.w || o.r) + 1.4) return null;
  }
  return u;
}
function updateOncoming() {
  if (!RACE || !FREE || PICK || state !== 'play' || RC.count > 0 || RC.done) return;
  if (-P.z + ONCOMING.lead < oncoming.next) return;
  const at = oncoming.next, side = oncoming.k % 2 ? 1 : -1;
  let u = oncomingSpot(at, side); if (u === null) u = oncomingSpot(at, -side);
  if (u === null) { oncoming.next += 12; return; }
  if (spawnGroomer(u, -at, 0, true, ONCOMING.speed)) { const g = groomers[groomers.length - 1]; g.free = true; g.u0 = g.u = u; g.maxRun = ONCOMING.travel; oncoming.made++; }
  oncoming.k++; oncoming.next = CFG.groomAt ? CFG.groomAt[oncoming.k] ?? 1e9 : at + ONCOMING.every;
}
function updateGroomers(dt) {
  updateOncoming();
  for (let i = groomers.length - 1; i >= 0; i--) {
    const g = groomers[i], d = P.z - g.z; g.t += dt;
    if (g.moving && d < (g.free ? 130 : 80) && g.z - g.z0 < g.maxRun && state !== 'title') {
      g.z += g.v * dt; g.u = g.free ? g.u0 : laneU(g.lane, g.z);
      if (Math.random() < dt * 30) { wpos(g.u + rand(-1.2, 1.2), g.z + 2.9, .4, _a); fx.emit(_a.x, _a.y, _a.z, rand(-2, 2), rand(1, 3), rand(2, 5), .5, rand(.25, .45), .8); }
      if (Math.random() < dt * 6) { wpos(g.u + .55, g.z - 1.4, 2.4, _a); fx.emit(_a.x, _a.y, _a.z, rand(-.3, .3), rand(1, 2), rand(-.3, .3), 1.2, rand(.3, .5), .35, .5, .52, .58); }
      if (!g.warned && d < 58 && state === 'play' && CTRL.lanes && g.lane === P.lane) { g.warned = true; pop('LØYPEMASKIN!', wpos(g.u, g.z + 3, 3.4), 'small'); buzz([10, 30, 10]); }
    }
    placeOnPath(g.it.g, g.u, g.z, Math.sin(g.t * (g.moving ? 18 : 3)) * (g.moving ? .025 : .004));
    if (g.z > P.z + 18) { g.it.used = false; g.it.g.visible = false; groomers.splice(i, 1); }
  }
}
const mWarn = [0, 1, 2].map(() => { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(3.2, 2.3, .35), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 })); sp.scale.set(2.6, 1.3, 1); sp.visible = false; scene.add(sp); return sp; });
function updateMWarn() {
  const on = [false, false, false];
  if (state === 'play') for (const g of groomers) if (g.moving && !g.free) { const dz = P.z - g.z; if (dz > 8 && dz < PHYS.sight + GRAM.warnT * (P.speed + g.v)) on[g.lane + 1] = true; }
  const zW = P.z - 26, pulse = .35 + .65 * (.5 + .5 * Math.sin(G.T * 11));
  mWarn.forEach((sp, i) => { sp.visible = on[i]; if (on[i]) { wpos(laneU(i - 1, zW), zW, 4.3, sp.position); sp.material.opacity = pulse; } });
}
/* ---- roofs of standing groomers, shared by the game and the simulator ----
   list: [{ z (centre), lane, ramp }]. s: { lane, z, h, vh, air, onRoof, climbT (-1 = not climbing), climbH0, soft } */
function machineUnder(list, lane, z, ext = PHYS.roofGapAuto / 2) {
  const h = PHYS.machineLen / 2 + ext;
  for (const m of list) if (m.lane === lane && z < m.z + h && z > m.z - h) return m;
  return null;
}
function roofStep(s, v, dt, list) {
  const RH = PHYS.ROOF_HEIGHT;
  if (s.climbT >= 0) {                                   // gliding up the ramp, no input needed
    s.climbT += dt; const k = Math.min(1, s.climbT / PHYS.climbT);
    s.h = s.climbH0 + (RH - s.climbH0) * (1 - (1 - k) * (1 - k)); s.air = false; s.vh = 0;
    if (k >= 1) { s.climbT = -1; s.onRoof = true; }
    return;
  }
  if (s.onRoof && !s.air) {
    if (machineUnder(list, s.lane, s.z)) s.h = RH;
    else { s.onRoof = false; s.air = true; s.vh = 0; s.soft = true; }   // roof ended, or changed lane: fall, soft landing
    return;
  }
  if (s.h < RH - .3) for (const m of list) if (m.ramp && m.lane === s.lane) {
    const dz = s.z - (m.z + PHYS.machineLen / 2);
    if (dz > 0 && dz < Math.max(.8, v * PHYS.climbT)) { s.climbT = 0; s.climbH0 = s.h; s.air = false; s.vh = 0; s.onRoof = false; return; }
  }
}
// ground height under you when you come down: a roof if there is one and you are above it
// (dropping off the end of a roof never lands you on the next one: a gap longer than roofGapAuto needs a jump)
function roofGround(s, list) { return !s.soft && machineUnder(list, s.lane, s.z) && s.h >= PHYS.ROOF_HEIGHT - .25 ? PHYS.ROOF_HEIGHT : 0; }
function machineHits(m, p) {      // front of a T, or the side/back of any groomer when you are not on the roof
  if (p.climbing || p.h >= PHYS.ROOF_HEIGHT - .25) return false;
  const hs = PHYS.hit, dz = m.z - p.z, half = PHYS.machineLen / 2;
  return dz > -(half + PHYS.playerHalfL) * hs - .4 && dz < (half + PHYS.playerHalfL) * hs + .4 && Math.abs(laneU(m.lane, m.z) - p.lat) < (1.15 + PHYS.playerHalfW) * PHYS.hit;
}
function teamHits(t, p) {         // a team cannot be jumped or ducked
  if (p.h > 2.6) return false;
  const dz = t.z - p.z;
  return dz > -PHYS.playerHalfL && dz < PHYS.teamLen + PHYS.playerHalfL && Math.abs(laneU(t.lane, t.z) - p.lat) < (.95 + PHYS.playerHalfW) * PHYS.hit;
}
// collision rules shared by the game and the headless simulator. p: { lat, z, h, air, dk, duck, now, landT, duckEndT, jumpBuf }
function obstacleHits(o, p) {
  const hs = PHYS.hit, dz = o.z - p.z, du = Math.abs(o.u - p.lat);
  if (!(dz > -(o.r * hs + PHYS.playerHalfL * hs) && dz < o.r * hs * .5 + .15 && du < (o.w || o.r) * hs + PHYS.playerHalfW * hs)) return false;
  if (o.duck) return !(p.dk >= .5 || p.duck > 0 || p.now - p.duckEndT < PHYS.grace);
  if (o.log) return !(p.air || p.h >= o.hgt || p.now - p.landT < PHYS.grace || p.jumpBuf > 0);
  return p.h < o.hgt;
}
function groomerHits(g, p) {
  const hs = PHYS.hit, dz = g.z - p.z, du = Math.abs(g.u - p.lat);
  return dz > -(2.9 + PHYS.playerHalfL) * hs && dz < 1.4 && du < (1.25 + PHYS.playerHalfW) * hs && p.h < 3;
}
const pState = () => ({ climbing: P.climbT >= 0, lat: CTRL.lanes ? laneU(P.lane, P.z) : P.lat, z: P.z, h: P.h, air: P.air, dk: P.dk, duck: P.duck, now: G.T, landT: P.landT ?? -9, duckEndT: P.duckEndT ?? -9, jumpBuf: P.jumpBuf || 0 });
function markSeen(o) { const dz = P.z - o.z; if (o.seenT === undefined && dz > 0 && dz < PHYS.sight) o.seenT = G.runT || 0; }
function groomerHit() {
  for (const g of groomers) {
    const du = Math.abs(g.u - P.lat), dz = g.z - P.z; markSeen(g);
    if (!g.sm && groomerHits(g, pState())) {
      if (G.turboT > 0) { g.sm = g.np = true; crashPlayer({ u: g.u, seenT: g.seenT }, 'tråkkemaskin'); }
      else if (P.inv <= 0) { g.np = true; crashPlayer({ u: g.u, seenT: g.seenT }, g.moving ? 'tråkkemaskin (kjørende)' : 'tråkkemaskin'); return; }
    }
    if (!g.np && dz > 3.2 && dz < 7) { g.np = true; if (P.inv <= 0 && G.turboT <= 0 && du < 3.2) nearMiss(g.moving ? 'RETT FORBI!' : 'NÆRE PÅ!', g.moving ? 120 : 60); }
  }
}
const DBG = { on: false, rows: null, fps: 60, quality: (() => { try { return localStorage.getItem('sj_quality') || 'high'; } catch (e) { return 'high'; } })() };

/* ================================================================
   FAIRNESS LAB
   PHYS: the one place for movement constants. The game, the obstacle generator, the bot and
   the headless simulator all read these.
================================================================ */
const PHYS = {
  ROOF_HEIGHT: 2.1,       // m, height of a standing groomer's roof
  machineLen: 6,          // m, length of a standing groomer (roof)
  roofGapAuto: 1.5,       // m, a gap between two roofs up to this is crossed by itself; longer needs a jump
  climbT: .3,             // s to glide up a ramp onto the roof
  REINDEER_SPEED_FACTOR: .35,   // a runaway team runs at you at this × your speed
  teamLen: 14,            // m, four reindeer in two pairs + the sleigh
  teamStart: 160,         // m ahead of you where a team starts running
  crashSlow: .7,          // speed kept after a crash
  stumbleWin: 20,        // s the park keeper stays on your tail after a stumble; a second stumble inside it = caught
  invT: 1.8,             // s of invulnerability after a crash
  laneChangeT: .16,      // s of the visual lane change; the logical lane switches at once on swipe
  jumpV: 9.8,            // take-off speed  -> airtime 2*jumpV/gravity = 0.65 s, apex 1.6
  gravity: 30,
  duckT: .75,            // s a duck lasts
  grace: .10,            // s leeway on jump and duck (buffer + late tolerance)
  sight: 70,             // m ahead the player can see obstacles
  hit: .75,              // collision boxes are 75 % of the visual size
  playerHalfW: .45, playerHalfL: .55,
  startSpeed: 16, accel: .45,
  speedAt(dist, zw, lv) { return lv.speed.base + Math.min(dist * lv.speed.ramp, lv.speed.cap) + 5 * zw; },
  reactAt(t) { return t < 75 ? 1.0 : Math.max(.6, 1.0 - (t - 75) / 105 * .4); },   // 1.0 s until 75 s, linear to 0.6 s at 180 s
  get airT() { return 2 * this.jumpV / this.gravity; },
  get laneK() { return Math.log(20) / this.laneChangeT; },
};

// seeded randomness: same seed = same course
function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function hash2(a, b) { let h = (a | 0) ^ Math.imul(b | 0, 0x9E3779B1); h = Math.imul(h ^ h >>> 16, 0x85EBCA6B); h = Math.imul(h ^ h >>> 13, 0xC2B2AE35); return (h ^ h >>> 16) >>> 0; }

/* ================================================================
   COURSE GRAMMAR (Jakt, lane mode)
   The course is built from small hand-made chunks (CHUNKS below), glued together by fixed rules.
   - Distances in a chunk are metres at REF speed 20 m/s. When placed they are stretched by
     (v/20)^0.8, so a chunk keeps its feel in time but gets a little tighter at high speed.
   - validateSequence() is the single rule check. It is used for the chunk check at start-up,
     the joint check between chunks, and by the generator before anything is placed.
================================================================ */
const GRAM = {
  base: .6,            // s between any two obstacle rows
  afterBanner: .9,     // s of empty course after a banner/gate (you cannot see behind it)
  afterLogSame: .6,    // s after landing before the next row, same lane
  afterLogChange: .8,  // s after landing before the next row when it needs a lane change
  twoLane: .9,         // s for a change across two lanes
  mAfterBL: 1.2,       // a moving groomer never within this after a banner or a log
  switchGap: 1.0,      // max one change of action type (jump / duck / lane) per this many s
  giftClear: .7,       // a gift line never leads into an obstacle with less than this to spare
  mSpeed: 10,          // m/s a moving groomer drives towards you (worst case)
  warnT: 1.5,          // s of warning before a moving groomer comes into sight
  roofLand: .6,        // s of empty lane after a roof ends (you land there)
  rAfterRoof: 2.0,     // a reindeer team never in a lane where a roof ends within this
  rWarn: 1.5,          // s: bell before a reindeer team comes into sight (2.0 for the intro chunk)
  rWarnIntro: 2.0,
  crackerLead: .5,     // the firecracker goes off this much before the bell (2.0 s before sight)
  refSpeed: 20, scalePow: .6,
};
const chunkScale = v => Math.max(1, Math.pow(v / GRAM.refSpeed, GRAM.scalePow));

/* Chunk text. One chunk starts with "id:". Rows: "<metres>: <left> <middle> <right>".
   .  empty      S  block (spruce, snowman, stag)   T  standing groomer, blade up (block from the ground)
   P  standing groomer with a snow ramp (drive up onto the roof)
   R  runaway reindeer team. The row is where you MEET it: the team starts rTravel() further ahead and runs
      at you, so in time it is exactly like a block standing at this row (distance / (your speed + its speed)
      measured from when it starts running). Its lane must be clear for the stretch it runs.
   M  groomer driving at you (off: FEATURES.oncomingGroomers; read as R)
   A groomer row starts at the machine's front; it is PHYS.machineLen long. A T or P that starts within
   5 m after the previous one in the same lane continues the roof (gaps up to 1.5 m are crossed by
   themselves, longer ones need a jump). Such rows keep their gaps in metres when a chunk is stretched.
   L  log (jump) B  banner/gate (duck)              g  gifts   G  big gift   b  snowball bucket
   gaver: "<from>-<to>:<lane>" or "<from>-<to>:<lane>><lane>" (a slanted line), comma separated, lanes 0 1 2.
   rolle: kalibrering | belønning | pause (optional)   lengde: metres (default: last row + 15) */
const CHUNKS_TXT = `
id: oppvarming-rett
tier: 0
inn: [0,1,2]
ut: [0,1,2]
lengde: 60
gaver: 4-60:1

id: oppvarming-skraa
tier: 0
inn: [0,1,2]
ut: [0,1,2]
lengde: 60
gaver: 4-20:1, 20-38:1>0, 38-60:0

id: oppvarming-sikksakk
tier: 0
inn: [0,1,2]
ut: [0,1,2]
lengde: 64
gaver: 4-16:1, 16-30:1>2, 30-44:2>1, 44-64:1

id: oppvarming-gavehaug
tier: 0
inn: [0,1,2]
ut: [0,1,2]
lengde: 56
lærer: "samle"
rader:
  20: g g g
  40: . G .
gaver: 4-18:0, 26-38:2

id: kalibrering-gran
tier: 1
rolle: kalibrering
inn: [0,1,2]
ut: [0,1]
lengde: 50
lærer: "hindring"
rader:
  24: . . S
gaver: 4-46:1

id: en-gran
tier: 1
inn: [0,1,2]
ut: [1,2]
rader:
  12: . S .
  32: S . .
gaver: 0-8:1>2, 8-46:2

id: stokk-over-alt
tier: 1
inn: [0,1,2]
ut: [0,2]
lærer: "hopp"
rader:
  14: L L L
  40: . S .
gaver: 2-22:1, 22-32:1>0, 32-52:0

id: banner-over-alt
tier: 1
inn: [0,1,2]
ut: [1]
lærer: "dukk"
rader:
  14: B B B
  38: S . S
gaver: 2-52:1

id: to-sperrer
tier: 1
inn: [0,1,2]
ut: [0,2]
rader:
  14: S . S
  32: . S .
gaver: 0-14:1, 16-30:1>0, 30-46:0

id: maskiner-staar
tier: 1
inn: [0,1,2]
ut: [0,2]
rader:
  10: . . T
  36: T . .
  56: . T .
gaver: 0-38:1, 40-52:1>2, 52-66:2

id: port-sving-venstre
tier: 2
inn: [0,1,2]
ut: [1]
rader:
  0:  . B .
  26: S . S
  48: . S S
  66: S . .
gaver: 4-20:1, 30-44:1>0, 44-48:0, 48-62:0>1, 62-76:1

id: slalom
tier: 2
inn: [0,1,2]
ut: [2]
rader:
  0:  S S .
  26: . S S
  52: S S .
gaver: -10-0:2, 2-24:2>0, 28-50:0>2

id: maskin-mot-deg
tier: 2
inn: [0,1,2]
ut: [1,2]
rader:
  0:  . M .
  30: S . .
gaver: -20-6:0, 6-18:0>2, 18-44:2

id: stokk-saa-sving
tier: 2
inn: [0,1,2]
ut: [0,2]
rader:
  0:  L L L
  32: S . S
  54: . S .
gaver: -8-36:1, 38-50:1>2, 50-64:2

id: banner-stokk
tier: 2
inn: [0,1,2]
ut: [1]
rader:
  0:  B B B
  30: L L L
  56: S . S
gaver: -6-70:1

id: tre-rader
tier: 2
inn: [0,1,2]
ut: [1,2]
rader:
  0:  S . .
  22: . . S
  46: . S .
  66: S . .
gaver: -6-26:1, 28-44:1>2, 44-76:2

id: port-med-gran
tier: 2
inn: [0,1,2]
ut: [0,2]
rader:
  0:  B B .
  28: S . S
  50: . S .
gaver: -8-10:2, 10-24:2>1, 24-32:1, 32-44:1>0, 44-60:0

id: smal-passasje
tier: 2
inn: [0,1,2]
ut: [1]
rader:
  0:  S . S
  20: T . S
  44: L L L
gaver: -8-58:1

id: dobbel-maskin
tier: 3
inn: [0,1,2]
ut: [0,2]
rader:
  0:  M . .
  32: . . M
  60: . S .
gaver: -16-40:1, 42-56:1>0, 56-72:0

id: port-saa-maskin
tier: 3
inn: [0,1,2]
ut: [1,2]
rader:
  0:  B B B
  46: . M .
  66: S . .
gaver: -6-40:0, 40-54:0>2, 54-80:2

id: sikksakk-tett
tier: 3
inn: [0,1,2]
ut: [0]
rader:
  0:  S S .
  26: . S S
  52: S S .
  78: . S S
gaver: -8-0:2, 2-24:2>0, 28-50:0>2, 54-76:2>0

id: stokk-banner-stokk
tier: 3
inn: [0,1,2]
ut: [0,1,2]
rader:
  0:  L L L
  30: B B B
  60: L L L
gaver: -6-74:1

id: maskin-og-sperrer
tier: 3
inn: [0,1,2]
ut: [1,2]
rader:
  0:  T . T
  26: . S .
  52: M . .
gaver: -10-8:1, 8-22:1>2, 22-64:2

id: port-sving-maskin
tier: 3
inn: [0,1,2]
ut: [1]
rader:
  0:  . B .
  26: S . S
  46: S . .
  78: . . M
gaver: -6-92:1

id: stokk-halv
tier: 1
inn: [0,1,2]
ut: [0,2]
lærer: "velg"
rader:
  14: L L .
  36: . S .
gaver: 0-30:0

id: banner-halv
tier: 1
inn: [0,1,2]
ut: [0,1]
rader:
  14: . B B
  38: . . S
gaver: 0-30:1, 32-50:1

id: gran-alle
tier: 1
inn: [0,1,2]
ut: [1]
rader:
  10: S . S
  26: S . S
  42: S . S
gaver: 0-56:1

id: kort-slalom
tier: 2
inn: [0,1,2]
ut: [0]
rader:
  0:  S S .
  24: . S S
  44: . S .
gaver: -8-0:2, 2-22:2>0, 22-58:0

id: maskinvegg
tier: 2
inn: [0,1,2]
ut: [0,2]
rader:
  0:  T . T
  18: T . T
  36: . T .
gaver: -6-16:1, 18-30:1>0, 30-50:0

id: hopp-eller-sving
tier: 2
inn: [0,1,2]
ut: [1,2]
rader:
  0:  L L S
  26: S . .
gaver: -8-40:1

id: dukk-hopp-sidevei
tier: 2
inn: [0,1,2]
ut: [1]
rader:
  0:  B B .
  26: . L L
  50: S . S
gaver: -8-30:0, 30-42:0>1, 42-64:1

id: maskin-i-midten
tier: 2
inn: [0,1,2]
ut: [0,2]
rader:
  0:  S . S
  24: . M .
gaver: 4-16:1>0, 16-40:0

id: port-og-mur
tier: 2
inn: [0,1,2]
ut: [0]
rader:
  0:  . B .
  24: T T .
  48: . T T
gaver: -8-26:2, 26-42:2>0, 42-60:0

id: gavefelle
tier: 2
inn: [0,1,2]
ut: [2]
rader:
  0:  . . S
  20: L L L
  32: . . G
  46: S . .
gaver: -6-16:1, 16-34:1>2, 36-56:2

id: smal-sving
tier: 2
inn: [0,1,2]
ut: [2]
rader:
  0:  S . S
  18: S . S
  36: . . S
  54: S S .
gaver: -8-30:1, 30-44:1>2, 44-66:2

id: hopp-tre-ganger
tier: 2
inn: [0,1,2]
ut: [0,1,2]
rader:
  0:  L L L
  26: L L L
  52: L L L
gaver: -6-66:1

id: lang-slalom
tier: 3
inn: [0,1,2]
ut: [2]
rader:
  0:  S S .
  24: . S S
  48: S S .
  72: . S S
  96: S S .
gaver: -8-0:2, 2-22:2>0, 26-46:0>2, 50-70:2>0, 74-94:0>2

id: kombinasjon
tier: 3
inn: [0,1,2]
ut: [0,2]
rader:
  0:  L L L
  26: . B .
  52: S . S
  74: . M .
gaver: -6-6:1, 54-66:1>0, 66-86:0

id: maskintrafikk
tier: 3
inn: [0,1,2]
ut: [0,2]
rader:
  0:  M . .
  26: . . M
  52: . M .
gaver: 4-24:1, 36-48:1>0, 48-64:0

id: porter-paa-rad
tier: 3
inn: [0,1,2]
ut: [0,1,2]
rader:
  0:  B B B
  24: . B .
  48: B . B
  72: L L L
gaver: -6-86:1

id: stokk-mellom-sperrer
tier: 3
inn: [0,1,2]
ut: [0,2]
rader:
  0:  S L S
  54: L S L
gaver: -8-30:1, 30-44:1>0, 44-60:0

id: dobbel-port-maskin
tier: 3
inn: [0,1,2]
ut: [1,2]
rader:
  0:  . B .
  24: B . B
  70: M . .
gaver: -6-74:1

id: smal-hopp
tier: 2
rader:
  0:  S . S
  30: L L L
  58: L L L
gaver: -6-70:1

id: smal-dukk
tier: 2
rader:
  0:  S . S
  30: B B B
  62: . S .
gaver: -6-44:1

id: delt-vei
tier: 2
rader:
  0:  L B L
  32: B L B
gaver: -6-44:1

id: dukk-i-gata
tier: 2
rader:
  0:  T . T
  28: S B S
  60: L L L
gaver: -6-74:1

id: hopp-i-gata
tier: 2
rader:
  0:  T . T
  26: T L T
  60: S . S
gaver: -6-74:1

id: hopp-dukk-hopp-dukk
tier: 3
rader:
  0:  L L L
  30: B B B
  60: L L L
  90: B B B
gaver: -6-104:1

id: hopp-dukk-smal
tier: 3
rader:
  0:  L L L
  30: B B B
  66: S . S
  96: L L L
gaver: -6-108:1

id: hopp-fire
tier: 3
rader:
  0:  L L L
  26: L L L
  52: S L S
  78: L L L
gaver: -6-90:1

id: porter-fire
tier: 3
rader:
  0:  B B B
  26: B B B
  52: S B S
  78: B B B
gaver: -6-90:1

id: sperre-hopp
tier: 3
rader:
  0:  S L S
  30: S L S
  66: L S L
gaver: -6-40:1

id: sperre-dukk
tier: 3
rader:
  0:  S B S
  28: S B S
  62: B S B
gaver: -6-38:1

id: rampe-intro
tier: 1
inn: [0,1,2]
ut: [0,1,2]
lærer: "rampe"
rader:
  16: . P .
gaver: 0-30:1

id: korridor
tier: 2
inn: [0,1,2]
ut: [2]
rader:
  0:  T T .
  7:  T T .
  14: T T .
gaver: -8-30:2

id: tak-hopp
tier: 2
inn: [0,1,2]
ut: [0,1,2]
lærer: "takhopp"
rader:
  0:  . P .
  7:  . T .
  17: . T .
gaver: -6-30:1

id: reinsdyr-intro
tier: 2
inn: [0,1,2]
ut: [2]
lærer: "reinsdyr"
rader:
  0:  T . .
  26: . R .
gaver: -8-48:2

id: korridor-reinsdyr
tier: 2
inn: [0,1,2]
ut: [0,1]
rader:
  0:  P T .
  7:  T T .
  14: T T .
  58: . . R
gaver: -8-26:0

id: dobbel-reinsdyr
tier: 3
inn: [0,1,2]
ut: [1]
rader:
  0:  R . .
  44: . . R
gaver: -12-60:1

id: tak-og-spann
tier: 3
inn: [0,1,2]
ut: [1]
rader:
  0:  . P .
  7:  . T .
  14: . T .
  21: . T .
  30: R . .
gaver: -6-30:1

id: takvei
tier: R
rolle: belønning
inn: [0,1,2]
ut: [0,1,2]
lengde: 40
rader:
  8:  . P .
  15: . T .
  22: . T .
gaver: 0-30:1

id: beloenning-gaveregn
tier: R
rolle: belønning
inn: [0,1,2]
ut: [0,1,2]
lengde: 32
rader:
  16: g G g
gaver: 2-30:1

id: beloenning-boette
tier: R
rolle: belønning
inn: [0,1,2]
ut: [0,1,2]
lengde: 32
rader:
  16: b g g
gaver: 2-30:2

id: beloenning-luftig
tier: R
rolle: belønning
inn: [0,1,2]
ut: [0,1,2]
lengde: 32
rader:
  16: G g G
gaver: 2-30:1

id: pause-kort
tier: R
rolle: pause
inn: [0,1,2]
ut: [0,1,2]
lengde: 64
gaver: 6-26:2, 26-40:2>1, 40-62:1

id: pause-lang
tier: R
rolle: pause
inn: [0,1,2]
ut: [0,1,2]
lengde: 80
gaver: 6-30:1, 30-46:1>2, 46-76:2

id: pause-boelger
tier: R
rolle: pause
inn: [0,1,2]
ut: [0,1,2]
lengde: 76
gaver: 4-18:0, 18-32:0>1, 32-46:1>2, 46-60:2>1, 60-74:1

id: pause-bøtte
tier: R
rolle: pause
inn: [0,1,2]
ut: [0,1,2]
lengde: 78
rader:
  40: . b .
gaver: 4-34:0, 46-74:2

id: pause-stjerne
tier: R
rolle: pause
inn: [0,1,2]
ut: [0,1,2]
lengde: 80
rader:
  36: g . g
  52: . G .
gaver: 4-30:1, 60-78:1
`;

function parseChunks(txt) {
  const out = []; let c = null, inRows = false;
  for (const raw of txt.split('\n')) {
    const line = raw.replace(/\s+$/, ''); if (!line.trim()) { inRows = false; continue; }
    const m = line.match(/^\s*([^:]+?):\s*(.*)$/); if (!m) continue;
    const key = m[1].trim(), val = m[2].trim();
    if (key === 'id') { c = { id: val.replace(/"/g, ''), tier: 1, inn: [0, 1, 2], ut: [0, 1, 2], rows: [], gaver: [], rolle: null, len: null }; out.push(c); inRows = false; continue; }
    if (!c) continue;
    if (inRows && /^-?\d+$/.test(key)) { const cells = val.split(/\s+/); if (cells.length === 3) c.rows.push({ d: +key, cells }); continue; }
    inRows = false;
    if (key === 'rader') inRows = true;
    else if (key === 'tier') c.tier = val === 'R' ? 'R' : +val;
    else if (key === 'inn' || key === 'ut') c[key] = JSON.parse(val);
    else if (key === 'rolle') c.rolle = val;
    else if (key === 'lengde') c.len = +val;
    else if (key === 'lærer') c.laerer = val.replace(/"/g, '');
    else if (key === 'gaver') c.gaver = val.replace(/"/g, '').split(',').map(s => s.trim()).filter(Boolean).map(s => {
      const g = s.match(/^(-?\d+)-(-?\d+):(\d)(?:>(\d))?$/); if (!g) return null;
      return { a: +g[1], b: +g[2], l0: +g[3], l1: g[4] != null ? +g[4] : +g[3] };
    }).filter(Boolean);
  }
  for (const k of out) { k.rows.sort((a, b) => a.d - b.d); if (k.len == null) k.len = (k.rows.length ? k.rows[k.rows.length - 1].d : 0) + 6; }
  return out;
}
function mirrorChunk(c) {
  return { ...c, id: c.id, mirror: true, inn: c.inn.map(l => 2 - l), ut: c.ut.map(l => 2 - l),
    rows: c.rows.map(r => ({ d: r.d, cells: [...r.cells].reverse() })), gaver: c.gaver.map(g => ({ ...g, l0: 2 - g.l0, l1: 2 - g.l1 })) };
}
/* Variation when a chunk is placed, so the same chunk does not look and play the same every time:
   a block (S) can be a standing groomer instead, and a log or banner across all lanes can leave one lane open.
   The generator always tries the varied chunk against the rules first and falls back to the plain one. */
function varyChunk(c, rng) {
  const rows = c.rows.map(r => {
    let cells = r.cells.map(ch => ch === 'S' && rng() < .22 ? 'T' : ch);
    if ((cells.every(ch => ch === 'L') || cells.every(ch => ch === 'B')) && rng() < .35) { cells = [...cells]; cells[(rng() * 3) | 0] = '.'; }
    return { d: r.d, cells };
  });
  return { ...c, rows, varied: true };
}
const isBlock = ch => ch === 'S' || ch === 'T' || ch === 'M' || ch === 'R';     // blocks a lane from the ground
const isMachine = ch => ch === 'T' || ch === 'P';
const isObstacleRow = cells => cells.some(ch => isBlock(ch) || ch === 'L' || ch === 'B' || ch === 'P');
const rTravel = () => PHYS.teamStart * PHYS.REINDEER_SPEED_FACTOR / (1 + PHYS.REINDEER_SPEED_FACTOR);   // m a team runs before you meet it
// machine runs: for each row and lane, is this machine a continuation of the roof before it, and with what gap?
function machineMeta(R) {
  const last = [null, null, null], meta = R.map(() => [null, null, null]), ends = [[], [], []], runs = [];
  R.forEach((r, i) => r.cells.forEach((ch, l) => {
    if (!isMachine(ch)) return;
    const pv = last[l], gap = pv ? r.d - (pv.d + PHYS.machineLen) : 99, cont = !!pv && gap <= 5 && gap > -1;
    if (pv && !cont) ends[l].push(pv.d + PHYS.machineLen);
    meta[i][l] = { cont, gap, run: cont ? pv.run : { lane: l, start: r.d, ramp: ch === 'P', end: 0 } };
    if (!cont) runs.push(meta[i][l].run);
    meta[i][l].run.end = r.d + PHYS.machineLen;
    last[l] = { d: r.d, run: meta[i][l].run };
  }));
  last.forEach((pv, l) => { if (pv) ends[l].push(pv.d + PHYS.machineLen); });
  return { meta, ends, runs };
}
const actOf = ch => ch === 'L' ? 'jump' : ch === 'B' ? 'duck' : null;

// coins of a chunk, as { d (chunk metres), lane (fractional), head (lane the line is heading to) }
function chunkCoins(c) {
  const out = [];
  for (const g of c.gaver) for (let d = g.a; d <= g.b + 1e-6; d += 2.4) {
    const t = g.b > g.a ? (d - g.a) / (g.b - g.a) : 0;
    out.push({ d, lane: g.l0 + (g.l1 - g.l0) * t, head: g.l1 });
  }
  for (const r of c.rows) r.cells.forEach((ch, l) => { if (ch === 'g') for (const q of [-2.4, 0, 2.4]) out.push({ d: r.d + q, lane: l, head: l }); });
  return out;
}

/* The single rule check.
   rows: [{ d, cells, v? }] sorted by d (absolute metres; v = player speed there, else speed(d)).
   coins: [{ d, lane, head }] (optional).  speed: number or function(d) -> m/s.
   start: { row, states } from an earlier call: continue the lane search from there (the generator
   carries it from chunk to chunk, so the check is exact over the whole run).
   Returns { ok, violations: [{ rule, d, id? }], end: { row, states } }. */
function validateSequence(rows, speed, coins = [], start = null) {
  const V = typeof speed === 'function' ? speed : () => speed;
  const R = rows.filter(r => isObstacleRow(r.cells));
  const viol = [];
  const add = (rule, r) => { if (!viol.some(v => v.rule === rule && v.d === r.d)) viol.push({ rule, d: r.d, id: r.id }); };
  const vOf = r => r.v ?? V(r.d);
  const vM = r => r.cells.includes('M') ? GRAM.mSpeed : 0;
  const { meta, ends, runs } = machineMeta(R);
  const pureCont = i => R[i].cells.every((ch, l) => !isObstacleRow([ch]) || (meta[i][l] && meta[i][l].cont));
  const half = PHYS.airT / 2, lc = PHYS.laneChangeT;
  // times along the sequence (relative speed for rows with a moving groomer)
  const T = [0];
  for (let i = 1; i < R.length; i++) T.push(T[i - 1] + (R[i].d - R[i - 1].d) / (vOf(R[i]) + vM(R[i])));
  // row rules (a row that only continues a roof is not a new decision: timing counts from the row before it)
  let pd = 0;
  for (let i = 1; i < R.length; i++) {
    if (pureCont(i)) continue;
    const dt = T[i] - T[pd], prev = R[pd].cells;
    if (dt < GRAM.base - 1e-6) add('grunnregel 0,6 s', R[i]);
    if (prev.includes('B') && dt < GRAM.afterBanner - 1e-6) add('skyggesone etter port 0,9 s', R[i]);
    if (R[i].cells.includes('M') || R[i].cells.includes('R')) for (let j = i - 1; j >= 0; j--) {
      if (T[i] - T[j] >= GRAM.mAfterBL) break;
      if (R[j].cells.includes('B') || R[j].cells.includes('L')) { add(R[i].cells.includes('R') ? 'reinsdyr innen 1,2 s etter port/stokk' : 'kjørende maskin innen 1,2 s etter port/stokk', R[i]); break; }
    }
    pd = i;
  }
  // roofs: the lane is empty for roofLand after a roof ends; no reindeer in a lane where a roof ends within rAfterRoof
  const rampEnds = [0, 1, 2].map(l => runs.filter(u => u.lane === l && u.ramp).map(u => u.end));   // roofs you can actually be on
  for (let l = 0; l < 3; l++) for (const e of rampEnds[l]) for (const r of R) {
    if (r.d <= e) continue;
    const t = (r.d - e) / (vOf(r) + vM(r)), ch = r.cells[l];
    if (t < GRAM.roofLand && ch !== '.' && !(isMachine(ch))) add('landing etter tak 0,6 s', r);
    if (ch === 'R' && t < GRAM.rAfterRoof) add('reinsdyr der et tak slutter (2,0 s)', r);
  }
  // reindeer: the lane must be clear for the stretch the team runs before you meet it
  R.forEach((r, i) => r.cells.forEach((ch, l) => {
    if (ch !== 'R') return;
    for (const q of R) if (q !== r && q.d > r.d && q.d <= r.d + rTravel() + PHYS.teamLen && q.cells[l] !== '.' && q.cells[l] !== 'B') add('reinsdyr kjører gjennom hindring', r);
  }));
  // path rules: dynamic programming over (lane, last action type) keeping the earliest last switch
  let states = new Map(), i0 = start ? R.indexOf(start.row) : -1;
  if (i0 >= 0) for (const [k, s] of start.states) states.set(k, { ...s, sw: s.sw - (start.t - T[i0]) });   // shift into this call's clock
  else { i0 = 0; if (R.length) R[0].cells.forEach((ch, l) => { if (!isBlock(ch)) { const a = actOf(ch); states.set(l + '|' + (a || 'none') + '|' + (ch === 'P'), { lane: l, type: a || 'none', sw: -99, roof: ch === 'P' }); } }); }
  const fails = {};
  for (let i = i0 + 1; i < R.length && states.size; i++) {
    const next = new Map(), dt = T[i] - T[i - 1], cells = R[i].cells, pc = R[i - 1].cells;
    for (const s of states.values()) for (let b = 0; b < 3; b++) {
      const cb = cells[b], mt = meta[i][b];
      let roof = false, roofJump = false;
      if (isMachine(cb)) {
        if (s.roof && s.lane === b && mt && mt.cont) { roof = true; roofJump = cb === 'T' && mt.gap > PHYS.roofGapAuto; }   // still on the roof
        else if (cb === 'P') roof = true;                                                                                 // up the ramp
        else continue;                                                                                                     // front of a T
      } else if (isBlock(cb)) continue;
      const ch = Math.abs(b - s.lane), jumped = pc[s.lane] === 'L';
      const free = dt - (jumped ? half : 0);
      if (jumped && free < (ch ? GRAM.afterLogChange : GRAM.afterLogSame) - 1e-6) { fails['landing etter stokk'] = 1; continue; }
      if (ch === 2 && dt < GRAM.twoLane - 1e-6) { fails['banebytte over to baner 0,9 s'] = 1; continue; }
      let type = s.type, sw = s.sw;
      if (ch) {
        let tc = T[i - 1] + (jumped ? half : 0);
        // long things in the lanes you cross (a groomer, a reindeer team) must be past first
        for (let x = Math.min(b, s.lane); x <= Math.max(b, s.lane); x++) if (x !== s.lane) {
          const px = pc[x], vv = vOf(R[i - 1]);
          if (isMachine(px)) tc = Math.max(tc, T[i - 1] + (PHYS.machineLen + 1.5) / vv);          // + margin: its back has to be clearly past
          else if (px === 'R') tc = Math.max(tc, T[i - 1] + (PHYS.teamLen + 1.5) / (vv * (1 + PHYS.REINDEER_SPEED_FACTOR)));
        }
        if (type !== 'lane' && type !== 'none') tc = Math.max(tc, sw + GRAM.switchGap);
        if (tc > T[i] - ch * lc + 1e-6) { fails['maks ett skifte per 1,0 s'] = 1; continue; }
        if (type !== 'lane' && type !== 'none') sw = tc;
        type = 'lane';
      }
      const a = roofJump ? 'jump' : actOf(cb);
      if (a && a !== type) {
        if (type !== 'none' && T[i] - sw < GRAM.switchGap - 1e-6) { fails['maks ett skifte per 1,0 s'] = 1; continue; }
        if (type !== 'none') sw = T[i];
        type = a;
      } else if (a) type = a;
      const k = b + '|' + type + '|' + roof, old = next.get(k);
      if (!old || sw < old.sw) next.set(k, { lane: b, type, sw, roof });
    }
    if (!next.size) { add('ingen vei: ' + (Object.keys(fails).join(', ') || 'alle baner sperret'), R[i]); break; }
    states = next;
  }
  // gift lines never lead into a blocked lane with less than giftClear to spare (roof gifts on a ramp run are fine)
  for (const c of coins) {
    const l = Math.round(c.lane); if (c.head !== l) continue;
    if (runs.some(u => u.lane === l && u.ramp && c.d >= u.start - 6 && c.d <= u.end + 1)) continue;
    for (const r of R) {
      if (r.cells[l] === 'R' && c.d >= r.d - GRAM.giftClear * vOf(r) && c.d <= r.d + rTravel()) { add('gaver i reinsdyrbanen', r); break; }
      const mt = meta[R.indexOf(r)][l];
      if (!isBlock(r.cells[l]) || (mt && mt.cont)) continue;
      const gap = (r.d - c.d) / (vOf(r) + vM(r));
      if (gap >= 0 && gap < GRAM.giftClear) { add('gavelinje inn i hindring', r); break; }
    }
  }
  return { ok: !viol.length, violations: viol, end: R.length ? { row: R[R.length - 1], states, t: T[R.length - 1] } : start };
}

// chunk rows at an offset, stretched by k; a groomer that continues a roof keeps its distance in metres
function placeRows(c, off, k, id) {
  const out = [], last = [null, null, null];
  for (const r of c.rows) {
    let d = off + r.d * k;
    r.cells.forEach((ch, l) => { const pv = last[l]; if (isMachine(ch) && pv && r.d - pv.o <= PHYS.machineLen + 5.5) d = pv.p + (r.d - pv.o); });
    r.cells.forEach((ch, l) => { if (isMachine(ch)) last[l] = { o: r.d, p: d }; });
    out.push({ d, cells: r.cells, id });
  }
  return out;
}
/* ---- chunk library per level: parse, mirror, check every chunk at the lowest and highest speed it can appear at ---- */
const TIER_RANGE = { 0: [0, 150], 1: [150, 1000], 2: [400, 1e6], 3: [900, 1e6], R: [150, 1e6] };
const CHUNKLIB = {};
function chunkLib(lvId) {
  if (CHUNKLIB[lvId]) return CHUNKLIB[lvId];
  const lv = LEVELS[lvId], all = [], bad = [];
  // feature flags: oncoming groomers become reindeer teams; chunks with switched-off things are left out
  const base = parseChunks(CHUNKS_TXT).map(c => FEATURES.oncomingGroomers ? c : { ...c, rows: c.rows.map(r => ({ ...r, cells: r.cells.map(ch => ch === 'M' ? 'R' : ch) })) })
    .filter(c => !c.rows.some(r => (r.cells.includes('P') && !FEATURES.groomerRoofs) || (r.cells.includes('R') && !FEATURES.runawayReindeer)));
  for (const c0 of base) for (const c of [c0, mirrorChunk(c0)]) {
    const errs = [];
    if (c.tier !== 'R' && c.tier <= 1 && c.rows.some(r => r.cells.includes('R'))) errs.push('reinsdyr i tier 0–1');
    if (c.tier !== 3 && c.rows.filter(r => r.cells.includes('R')).length > 1) errs.push('mer enn ett reinsdyrspann under tier 3');
    if (c.tier !== 'R' && c.tier <= 1 && c.rows.some(r => r.cells.includes('M'))) errs.push('kjørende maskin i tier 0–1');
    if (c.tier !== 3 && c.rows.filter(r => r.cells.includes('M')).length > 1) errs.push('mer enn én kjørende maskin under tier 3');
    if (c.tier === 0 && c.rows.some(r => isObstacleRow(r.cells))) errs.push('hindring i oppvarming');
    const [d0, d1] = TIER_RANGE[c.tier];
    for (const v of [PHYS.speedAt(d0, 0, lv), PHYS.speedAt(Math.min(d1, 1e5), 0, lv) + 5]) {
      const k = chunkScale(v), rows = placeRows(c, 0, k), coins = chunkCoins(c).map(q => ({ ...q, d: q.d * k }));
      const res = validateSequence(rows, v, coins);
      for (const e of res.violations) errs.push(`${e.rule} (rad ${Math.round(e.d / k)} m, ${v.toFixed(0)} m/s)`);
    }
    if (errs.length) bad.push({ id: c.id + (c.mirror ? ' (speil)' : ''), errs }); else all.push(c);
  }
  if (bad.length) console.warn('[chunks] ulovlige chunks trekkes ikke:', bad);
  return CHUNKLIB[lvId] = { all, bad };
}
// joint check: every pair that can follow each other, at top speed: how much slack does the joint need?
function chunkJoints(lvId) {
  const lib = chunkLib(lvId), lv = LEVELS[lvId], vTop = c => PHYS.speedAt(Math.min(TIER_RANGE[c.tier][1], 1e5), 0, lv) + 5;
  let pairs = 0, needSlack = 0, maxSlack = 0, impossible = [];
  for (const a of lib.all) for (const b of lib.all) {
    if (!a.rows.length || !b.rows.length) continue;
    pairs++;
    let found = -1; const v = Math.min(vTop(a), vTop(b)), k = chunkScale(v);   // the fastest both can appear at
    for (let s = 0; s <= 120; s += 4) {
      const off = a.len * k + s, rows = [...placeRows(a, 0, k), ...placeRows(b, off, k)];
      if (validateSequence(rows, v).ok) { found = s; break; }
    }
    if (found < 0) impossible.push(a.id + ' → ' + b.id); else { if (found > 0) needSlack++; maxSlack = Math.max(maxSlack, found); }
  }
  return { pairs, needSlack, maxSlack, impossible: impossible.length, impossibleList: impossible.slice(0, 10) };
}

/* ---- Generator: rhythm + chunks. Pure data, seeded. ----
   warm-up (tier 0, until 150 m) -> calibration -> reward -> challenges (2 or 3) -> pause -> easy -> challenges ... */
function newGen(seed, lvId) {
  return { seed, lv: lvId, rng: mulberry32(hash2(seed, 77)), next: 0, chunks: new Map(), rows: [], coins: [], pickups: [], placed: [], endD: 0,
    phase: 'warm', chal: 0, chalTarget: 2, recent: [], tz: 0, t: 0, pads: [], spDone: new Set(), spList: [],
    stats: { chunks: 0, slackM: 0, slackJoints: 0, fallback: 0, rows: 0, resample: 0, skipped: 0, movingOff: 0 } };
}
function genTimeAt(gen, z) {            // time from the start to reach z, from the speed curve
  const lv = LEVELS[gen.lv];
  while (gen.tz - 4 >= z) { const zz = gen.tz - 2; gen.t += 4 / Math.max(PHYS.startSpeed, PHYS.speedAt(-zz, zoneW(zz), lv)); gen.tz -= 4; }
  return gen.t + (gen.tz - z) / PHYS.speedAt(-z, zoneW(z), lv);
}
const DIFF = {          // the knobs for how hard a run gets
  tier1: 400, tier2: 900, tier3: 2000,        // m: only tier 1 before, tier 2 before, half tier 3 before, then tier3Late
  tier3Mid: .5, tier3Late: .8,
  chal: [[400, 2], [900, 3], [2000, 4], [1e9, 6]],   // challenges in a row between two pauses, by distance
  noRepeat: 8,                                // a chunk does not come back until this many others have been used
};
const chalFor = (d, rng) => { const n = DIFF.chal.find(q => d < q[0])[1]; return rng() < .3 ? n + 1 : n; };
function tierFor(d, rng) {
  if (d < 150) return 0;
  if (d < DIFF.tier1) return 1;
  if (d < DIFF.tier2) return rng() < .1 ? 1 : 2;
  if (d < DIFF.tier3) return rng() < DIFF.tier3Mid ? 3 : 2;
  return rng() < DIFF.tier3Late ? 3 : 2;
}
// speed the generator plans with: the highest target speed of the last 320 m (speed only follows the target
// slowly, e.g. you are still fast just after leaving a gorge), plus a small margin
function genSpeed(gen) {
  if (gen.V) return gen.V;
  const lv = LEVELS[gen.lv], f = d => PHYS.speedAt(Math.max(0, d), zoneW(-Math.max(0, d)), lv), cache = new Map();
  const after = d => {             // the speed arrows before a loop or a jump leave you faster for a while: plan for it
    let e = 0; for (const n of [Math.floor(d / SPX.every), Math.floor(d / SPX.every) - 1]) { if (n < 0) continue; const s = spSlotS(gen.seed, gen.lv, n); if (s.padEnd !== undefined && d >= s.padFrom - 20 && d < s.padEnd + 495) e = Math.max(e, (SPX.padMax + 1) * Math.min(1, 1.3 - (d - s.padEnd) / 380)); }
    return gen.noSP ? 0 : e; };
  return gen.V = d => { const k = Math.round(d / 5); let m = cache.get(k); if (m === undefined) { m = 0; for (let x = k * 5 - 320; x <= k * 5; x += 10) m = Math.max(m, f(x)); cache.set(k, m += .5 + after(k * 5)); } return m; };
}
// a spectacle stretch: no chunk inside it; the halfpipe brings its own rows, the others speed arrows and gifts
function spEmit(gen, sl) {
  const V = genSpeed(gen);
  gen.spDone.add(sl.n); gen.spList.push(sl);
  const info = { id: sl.id, tier: 0, rolle: 'spektakel', mirror: false, varied: false, d0: sl.b0, d1: sl.b1 };
  gen.placed.push(info);
  if (sl.rows.length) {
    let ti = gen.rows.findIndex(r => r.d > sl.b0 - 140); if (ti < 0) ti = gen.rows.length;
    if (gen.dp) ti = Math.min(ti, Math.max(0, gen.rows.indexOf(gen.dp.row)));
    const rows = sl.rows.map(r => ({ d: r.d, cells: r.cells.slice() }));
    let res = validateSequence([...gen.rows.slice(ti), ...rows], V, [], gen.dp);
    while (!res.ok && rows.length > 1) { rows.shift(); gen.stats.spDropped = (gen.stats.spDropped || 0) + 1; res = validateSequence([...gen.rows.slice(ti), ...rows], V, [], gen.dp); }   // too tight to the chunk before: leave out the first row
    if (res.ok) {
      gen.dp = res.end;
      for (const r of rows) { r.chunk = info; r.items = r.cells.flatMap((ch, l) => ch === 'S' ? [{ lane: l - 1, sub: 'snowman' }] : []); gen.rows.push(r); gen.stats.rows++; }
    } else gen.stats.spDropped = (gen.stats.spDropped || 0) + 1;
  }
  for (const q of sl.coins) gen.coins.push({ d: q.d, lane: q.lane, h: q.hp !== undefined ? q.hp - spH(laneU(q.lane, -q.d), -q.d) : q.h });
  for (const q of sl.pads) gen.pads.push({ d: q.d, lane: q.lane });
  for (const q of sl.picks) gen.pickups.push(q);
  gen.endD = sl.b1; if (gen.phase !== 'warm') { gen.phase = 'chal'; gen.chal = 0; gen.chalTarget = chalFor(sl.b1, gen.rng); } gen.lastUt = null; gen.stats.sp = (gen.stats.sp || 0) + 1;
  return info;
}
function genPlace(gen) {
  const lib = chunkLib(gen.lv), rng = gen.rng, d = gen.endD, V = genSpeed(gen);
  const sl = gen.noSP ? null : spNext(gen.seed, gen.lv, d);
  if (sl && !gen.spDone.has(sl.n) && d >= sl.b0 - 25) return spEmit(gen, sl);
  // what kind of chunk comes next
  let want;
  if (gen.phase === 'warm') { if (d < 150) want = c => c.tier === 0; else { gen.phase = 'cal'; } }
  if (!want && gen.phase === 'cal') { want = c => c.rolle === 'kalibrering'; gen.phase = 'reward'; }
  else if (!want && gen.phase === 'reward') { want = c => c.rolle === 'belønning'; gen.phase = 'chal'; gen.chal = 0; gen.chalTarget = chalFor(d, rng); }
  else if (!want && gen.phase === 'chal' && gen.chal >= gen.chalTarget) { want = c => c.rolle === 'pause'; gen.phase = 'post'; }
  else if (!want && gen.phase === 'post') { const t = d < DIFF.tier1 ? 1 : 2; want = c => c.tier === t && !c.rolle; gen.phase = 'chal'; gen.chal = 1; gen.chalTarget = chalFor(d, rng); }
  else if (!want) { const t = tierFor(d, rng); want = c => c.tier === t && !c.rolle; gen.chal++; }
  const hasR = c => c.rows.some(r => r.cells.includes('R'));
  const okR = c => !hasR(c) || (gen.seenR ? c.id !== 'reinsdyr-intro' : c.id === 'reinsdyr-intro');   // the first team of a run is always the intro
  let cands = lib.all.filter(c => want(c) && okR(c) && !gen.recent.includes(c.id));
  if (!cands.length) cands = lib.all.filter(c => want(c) && okR(c));
  // shuffle (seeded), prefer chunks whose entry lanes meet the last exit lanes
  cands = cands.map(c => ({ c, k: rng() + (gen.lastUt && !c.inn.some(l => gen.lastUt.includes(l)) ? 1 : 0) })).sort((a, b) => a.k - b.k).map(x => x.c);
  const v = V(d + 20), k = chunkScale(v);
  let ti = gen.rows.findIndex(r => r.d > d - 140); if (ti < 0) ti = gen.rows.length;
  if (gen.dp) ti = Math.min(ti, Math.max(0, gen.rows.indexOf(gen.dp.row)));
  // never cut a roof in two: a groomer in the middle of a roof would look like the front of a new one
  while (ti > 0 && gen.rows[ti].cells.some((ch, l) => isMachine(ch) && isMachine(gen.rows[ti - 1].cells[l]) && gen.rows[ti].d - gen.rows[ti - 1].d < PHYS.machineLen + 6)) ti--;
  const tail = gen.rows.slice(ti);
  for (const c0 of cands) for (const c of (rng() < .7 ? [varyChunk(c0, rng), c0] : [c0])) {
    for (let s = 0; s <= 120; s += 4) {
      const off = d + s;
      if (sl && !gen.spDone.has(sl.n) && off + c.len * k > sl.b0 - 6) break;   // must end before the next spectacle stretch
      const rows = placeRows(c, off, k, c.id);
      const coins = chunkCoins(c).map(q => ({ ...q, d: off + q.d * k }));
      // a roof never continues across a chunk joint (the first groomer of a roof knows where the roof ends)
      if (rows.some(r => r.cells.some((ch, l) => isMachine(ch) && tail.some(q => isMachine(q.cells[l]) && r.d - (q.d + PHYS.machineLen) <= 6)))) { gen.stats.resample++; continue; }
      const res = validateSequence([...tail, ...rows], V, coins, gen.dp);
      if (!res.ok) { gen.stats.resample++; continue; }
      // accept
      if (s) { gen.stats.slackJoints++; gen.stats.slackM += s; }
      const info = { id: c.id, tier: c.tier, rolle: c.rolle, mirror: !!c.mirror, varied: !!c.varied, d0: d, d1: off + c.len * k };
      gen.placed.push(info);
      if (hasR(c)) gen.seenR = true;
      const mm = machineMeta([...tail.filter(r => r.cells.some(isMachine)), ...rows]).meta.slice(-rows.length);
      rows.forEach((r, ri) => {
        r.chunk = info;
        r.items = []; r.cells.forEach((ch, l) => {
          if (ch === 'S') { const q = rng(); r.items.push({ lane: l - 1, sub: q < .5 ? 'tree' : q < (gen.lv === 'tirol' ? .78 : .62) ? 'stag' : 'snowman' }); }
          else if (isMachine(ch)) { const mt = mm[ri][l]; r.items.push({ lane: l - 1, sub: 'machine', ramp: ch === 'P', cont: !!(mt && mt.cont), gap: mt ? mt.gap : 99, rampRun: !!(mt && mt.run.ramp), runEnd: mt ? mt.run.end - r.d : PHYS.machineLen }); }
          else if (ch === 'R') r.items.push({ lane: l - 1, sub: 'team', intro: c.id === 'reinsdyr-intro', gv: 0 });
          else if (ch === 'M') r.items.push({ lane: l - 1, sub: 'groomer', moving: true, gv: 7.5 + rng() * 2.5 });
          else if (ch === 'G') gen.pickups.push({ d: r.d, lane: l - 1, type: 'gift' });
          else if (ch === 'b') gen.pickups.push({ d: r.d, lane: l - 1, type: 'ammo' });
        });
        if (isObstacleRow(r.cells)) { gen.rows.push(r); gen.stats.rows++; }
      });
      // coins: arc over logs, up ramps and along roofs, arc over roof gaps
      const RH = PHYS.ROOF_HEIGHT;
      for (const q of coins) {
        const l = Math.round(q.lane); let h = 0;
        for (const r of rows) if (r.cells[l] === 'L' && Math.abs(r.d - q.d) < 4.5) h = Math.max(h, 1.7 - (r.d - q.d) ** 2 * .07);
        for (const r of rows) if (isMachine(r.cells[l])) {
          if (q.d >= r.d && q.d <= r.d + PHYS.machineLen) h = Math.max(h, RH);
          else if (r.cells[l] === 'P' && q.d < r.d && q.d > r.d - 5) h = Math.max(h, RH * (1 - (r.d - q.d) / 5));
          else if (q.d > r.d + PHYS.machineLen && q.d < r.d + PHYS.machineLen + 5 && rows.some(o => isMachine(o.cells[l]) && o.d > q.d && o.d - q.d < 5)) h = Math.max(h, RH + 1.1);
        }
        gen.coins.push({ d: q.d, lane: q.lane - 1, h });
      }
      gen.dp = res.end;
      gen.recent.push(c.id); if (gen.recent.length > DIFF.noRepeat) gen.recent.shift();
      gen.lastUt = c.ut; gen.endD = info.d1; gen.stats.chunks++;
      return info;
    }
  }
  // nothing fits: leave an empty stretch and try again next time (never breaks a rule)
  if (sl && !gen.spDone.has(sl.n) && d + 30 >= sl.b0 - 25) return spEmit(gen, sl);   // the gap up to the stretch is too short for any chunk
  gen.stats.fallback++; (gen.fbLog = gen.fbLog || []).push(gen.phase + ':' + Math.round(d) + ':' + cands.length); gen.endD = d + 30;
  return null;
}
function genChunk(gen, i) {
  const out = { ramps: [], rows: [], coins: [], pickups: [], pads: [] };
  if (i < 0) return out;
  const a = i * CH, b = (i + 1) * CH;
  while (gen.endD < b + 160) genPlace(gen);
  const pat = cells => cells.map(ch => isBlock(ch) || ch === 'P' ? 'B' : ch === 'L' ? 'L' : ch === 'B' ? 'H' : '.').join('');
  for (const r of gen.rows) if (r.d >= a && r.d < b) {
    const z = -r.d;
    out.rows.push({ z, cells: r.cells, pat: pat(r.cells), items: r.items, chunk: r.chunk, t: genTimeAt(gen, z), v: PHYS.speedAt(r.d, zoneW(z), LEVELS[gen.lv]) });
    if (DBG.rows) DBG.rows.push({ z: Math.round(z), pat: pat(r.cells), chunk: r.chunk.id });
  }
  for (const c of gen.coins) if (c.d >= a && c.d < b) out.coins.push({ z: -c.d, lane: c.lane, h: c.h });
  for (const p of gen.pickups) if (p.d >= a && p.d < b) out.pickups.push({ z: -p.d, lane: p.lane, type: p.type });
  for (const p of gen.pads) if (p.d >= a && p.d < b) out.pads.push({ z: -p.d, lane: p.lane });
  return out;
}
function genGet(gen, i) {
  if (i < 0) return genChunk(gen, -1);
  while (gen.next <= i) { gen.chunks.set(gen.next, genChunk(gen, gen.next)); gen.next++; }
  return gen.chunks.get(i);
}
const genChunkAt = (gen, d) => { for (let i = gen.placed.length - 1; i >= 0; i--) if (gen.placed[i].d0 <= d) return gen.placed[i]; return null; };
let GEN = null;

/* ---- Bot: sees only what the player sees (within PHYS.sight, after its reaction time) ---- */
/* Bots. expert and normal plan perfectly; they show whether the course CAN be driven.
   The human bots make the mistakes people make, so they say something about how HARD it is.
   The numbers are set from what is typical for people on a phone, not tuned to give a result:
   - react / reactSd: choice reaction time per obstacle (mean, spread), ~0.5–0.7 s for people
   - lapse / lapseT: chance of not noticing an obstacle at once, and how much later you do
   - look: how many rows ahead you plan (people: about two)
   - swipeErr: chance a swipe goes wrong (not registered 40 %, two lanes 40 %, wrong way 20 %);
     you notice and fix it after fixT
   - timeSd: spread in when you jump or duck (s); miss: chance you forget to jump or duck at all
   - swipeGap: shortest time between two swipes (lift the thumb and swipe again) */
const BOTS = {
  expert: { react: .25 },
  normal: { react: .45 },
  human: { react: .65, reactSd: .15, lapse: .04, lapseT: .5, look: 2, swipeErr: .04, fixT: .35, timeSd: .1, miss: .02, swipeGap: .16, human: true },   // vanlig spiller
  ovet: { react: .5, reactSd: .1, lapse: .015, lapseT: .4, look: 2, swipeErr: .02, fixT: .3, timeSd: .07, miss: .008, swipeGap: .14, human: true },   // øvet spiller
};
function newBot(name, seed = (Math.random() * 2 ** 31) | 0) {
  const P0 = BOTS[name] || BOTS.normal;
  return { name, ...P0, react: P0.react, seen: new Map(), dec: new Map(), rng: mulberry32(hash2(seed, 4711)), busyT: -9, wrongT: -9, wantLane: null };
}
const gauss = rng => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
// p: { lane, z, v, air, duck, now, laneMoving }   obs: [{ key, z, lanes:[-1..1], kind:'B'|'L'|'H', vrel }]
function botThink(B, p, obs, act) {
  const rows = [];
  for (const o of obs) {
    const dz = p.z - o.z, dzEnd = p.z - (o.zEnd ?? o.z); if (dzEnd < -1.5 || dz > (o.heard ? 400 : PHYS.sight)) continue;   // long things block until their back end is passed; a team you hear the bell for counts as seen
    let s0 = B.seen.get(o.key);
    if (s0 === undefined) {                                   // first seen: when will I have reacted to it?
      let rt = B.react;
      if (B.human) { rt = Math.max(.25, B.react + gauss(B.rng) * B.reactSd); if (B.rng() < B.lapse) rt += B.lapseT; }
      s0 = p.now + rt; B.seen.set(o.key, s0);
    }
    if (p.now < s0) continue;                                 // not reacted to yet
    const tA = Math.max(0, dz) / Math.max(1, p.v + (o.vrel || 0));
    const tEnd = Math.max(0, dzEnd) / Math.max(1, p.v + (o.vrel || 0));
    let r = rows.find(r => Math.abs(r.tA - tA) < .12);
    if (!r) { r = { tA, tEnd, st: ['.', '.', '.'], key: o.key }; rows.push(r); }
    r.tEnd = Math.max(r.tEnd, tEnd);
    for (const l of o.lanes) { const c = r.st[l + 1]; if (c !== 'B') r.st[l + 1] = o.kind === 'B' ? 'B' : (c === '.' ? o.kind : c); }
  }
  rows.sort((a, b) => a.tA - b.tA);
  const look = rows.slice(0, B.look || 4);
  // search lane paths through the next rows: max one lane change per PHYS.laneChangeT
  let best = null;
  const busy = p.laneMoving ? PHYS.laneChangeT * .6 : 0;
  const path = [];
  // score: fewest lane changes, but paths with a tight lane-change window (< .25 s spare) are avoided when possible
  const dfs = (k, lane, tPrev, changes, first, slack = 9) => {
    const pr = k > 0 ? look[k - 1] : null;
    if (k === look.length) { const sc = changes + (slack < .25 ? 3 : 0); if (!best || sc < best.sc) best = { sc, first, path: path.slice() }; return; }
    const r = look[k];
    for (let l = -1; l <= 1; l++) {
      if (r.st[l + 1] === 'B') continue;
      // crossing a lane that is still blocked by the previous row (e.g. a long groomer beside us) must wait until it has passed
      let t0 = tPrev;
      if (pr) for (let x = Math.min(l, lane); x <= Math.max(l, lane); x++) if (x !== lane && (pr.st[x + 1] === 'B' || pr.st[x + 1] === 'P')) t0 = Math.max(t0, pr.tEnd);
      const win = r.tA - t0 - (k === 0 ? busy : 0), d = Math.abs(l - lane);
      if (d * PHYS.laneChangeT * .75 > win) continue;   // never stricter than the course rules
      path[k] = l; dfs(k + 1, l, r.tA, changes + d, k === 0 ? l : first, d ? Math.min(slack, win - d * PHYS.laneChangeT) : slack);
    }
  };
  dfs(0, p.lane, 0, 0, p.lane);
  if (!best && look.length) {           // no full path: survive as many rows as possible
    for (let m = look.length - 1; m >= 1 && !best; m--) { const keep = look; look.length = m; dfs(0, p.lane, 0, 0, p.lane); }
  }
  let target = best ? best.first : p.lane;
  if (best && target === p.lane) {          // start the next planned change early if the lane next to us is free in every row before it
    const k = best.path.findIndex(l => l !== p.lane);
    if (k > 0) { const step = p.lane + Math.sign(best.path[k] - p.lane); if (look.slice(0, k).every(r => r.st[step + 1] !== 'B' && r.st[step + 1] !== 'P')) target = step; }   // (a groomer beside you can't be entered from the side)
  }
  B.dbgS = target + ' ' + look.map(r => r.st.join('') + '@' + r.tA.toFixed(2) + '-' + r.tEnd.toFixed(2)).join(' ');
  if (B.human && p.now < B.busyT) target = p.lane;          // thumb still busy, or just noticed a wrong swipe
  if (target !== p.lane && !p.laneMoving) {
    const dir = Math.sign(target - p.lane);
    if (B.human) {
      B.busyT = p.now + B.swipeGap;
      if (B.rng() < B.swipeErr) {                             // the swipe goes wrong; you notice after fixT
        const k = B.rng(); B.busyT = p.now + B.fixT;
        if (k < .4) { /* not registered */ } else if (k < .8) { act.lane(dir); act.lane(dir); } else act.lane(-dir);
      } else act.lane(dir);
    } else act.lane(dir);
  }
  const nx = rows.find(r => r.tA >= 0 && (r.st[p.lane + 1] === 'L' || r.st[p.lane + 1] === 'H'));
  if (nx) {
    const here = nx.st[p.lane + 1];
    let jT = .2, dT = .3, skip = false;
    if (B.human) {                                            // per obstacle: a bit early or late, sometimes forgotten
      let d = B.dec.get(nx.key);
      if (!d) { d = { j: .25 + gauss(B.rng) * B.timeSd, d: .32 + gauss(B.rng) * B.timeSd, miss: B.rng() < B.miss }; B.dec.set(nx.key, d); }
      jT = d.j; dT = d.d; skip = d.miss;
    }
    if (!skip && here === 'L' && nx.tA < jT && !p.air) act.jump();
    if (!skip && here === 'H' && nx.tA < dT && p.duck <= 0) act.duck();
  }
}
// how the bot sees a standing groomer: a ramp (P) is a way up, a groomer that continues the roof you are on is
// passable (a jump if the gap is long), anything else blocks the lane
// A whole roof (groomers one after another in a lane) is ONE row for the bot, from the first front to the end
// of the last roof: passable if it starts with a ramp, blocked if not. On the roof, a long gap is a jump.
function machineView(m, p) {
  const front = m.z + PHYS.machineLen / 2;
  if (m.cont) return !m.ramp && m.gap > PHYS.roofGapAuto ? { key: m, z: front, lanes: [m.lane], kind: 'L' } : null;   // a gap you can see from afar: jump it when you are up there
  return { key: m, z: front, zEnd: front - (m.runEnd || PHYS.machineLen), lanes: [m.lane], kind: m.ramp ? 'P' : 'B' };
}
function lanesCovered(u, halfW, z) { const r = []; for (let l = -1; l <= 1; l++) if (Math.abs(laneU(l, z) - u) < halfW * PHYS.hit + PHYS.playerHalfW * PHYS.hit + .02) r.push(l); return r; }

/* ---- Headless simulator: same generator, same PHYS, same hit rules, no rendering ---- */
function simRun(seed, lvId, botName, maxT) {
  const lv = LEVELS[lvId], gen = newGen(seed, lvId), B = newBot(botName, seed), dt = 1 / 60;
  const p = { onRoof: false, climbT: -1, climbH0: 0, soft: false, lane: 0, lat: 0, z: 0, v: PHYS.startSpeed, dist: 0, t: 0, air: false, h: 0, vh: 0, duck: 0, dk: 0, inv: 0, lastHitT: -99, q: 0, jumpBuf: 0, landT: -9, duckEndT: -9 };
  let obs = [], gi = 0, step = 0, sp = 0, mach = [], hadRamp = false, usedRoof = false, nappet = 0;
  const padL = [], spSt = new Map(), spS = { loops: 0, loopFail: 0, jumps: 0, jumpSide: 0, jumpBridge: 0, jumpFail: 0, pipes: 0, bobs: 0, pads: 0 };
  p.boost = 0;
  const hits = [], seq = [];
  const finish = died => {   // rule check of the course as it was actually driven (real speed at every row)
    const driven = seq.filter(r => r.v !== undefined);
    const chk = validateSequence(driven, 20);
    return { breaks: chk.violations.length, breakList: chk.violations.slice(0, 3), chunk: died ? hits[hits.length - 1].chunk : null, hadRamp, usedRoof, nappet, sp: spS };
  };
  const add = i => {
    const c = genGet(gen, i);
    for (const pd of c.pads) padL.push({ d: -pd.z, lane: pd.lane });
    for (const row of c.rows) {
      seq.push({ d: -row.z, cells: row.cells, id: row.chunk && row.chunk.id });
      const z = row.z, pat = row.pat, lw = laneW(z), n0 = obs.length;
      for (const it of row.items) {
        if (it.sub === 'groomer') obs.push({ g: true, z, z0: z, u: laneU(it.lane, z), lane: it.lane, moving: it.moving, gv: it.gv, kind: it.moving ? 'tråkkemaskin (kjørende)' : 'tråkkemaskin' });
        else if (it.sub === 'machine') { const m = { mach: true, z: z - PHYS.machineLen / 2, lane: it.lane, ramp: it.ramp, cont: it.cont, gap: it.gap, rampRun: it.rampRun, runEnd: it.runEnd, kind: it.ramp ? 'tråkkemaskin (rampe)' : 'tråkkemaskin (står)' }; obs.push(m); mach.push(m); }
        else if (it.sub === 'team') obs.push({ team: true, z: z - rTravel(), z0: z, lane: it.lane, intro: it.intro, kind: 'reinsdyrspann' });
        else obs.push({ z, u: laneU(it.lane, z), r: it.sub === 'tree' ? 1 : .8, w: it.sub === 'snowman' ? .9 : .95, hgt: 9, block: true, kind: it.sub === 'tree' ? 'gran' : it.sub === 'stag' ? 'hjort (står)' : 'snømann' });
      }
      for (let l = 0; l < 3;) {
        const ch = pat[l]; let e = l; while (e + 1 < 3 && pat[e + 1] === ch && ch !== 'B' && ch !== '.') e++;
        const uc = ((l + e) / 2 - 1) * lw, hw = (e - l + 1) * lw / 2;
        if (ch === 'L') obs.push({ z, u: uc, r: .55, w: hw - .1, hgt: .9, log: true, kind: 'tømmerstokk' });
        else if (ch === 'H') obs.push({ z, u: uc, r: .35, w: hw - .1, hgt: 99, duck: true, kind: 'julebanner' });
        l = e + 1;
      }
      for (let k = n0; k < obs.length; k++) obs[k].chunk = row.chunk && row.chunk.id;
    }
  };
  const act = {
    lane(dir) { p.lane = clamp(p.lane + dir, -1, 1); },   // logical lane switches at once
    jump() { if (p.air || p.climbT >= 0) { p.jumpBuf = PHYS.grace; return; } p.duck = 0; p.air = true; p.vh = PHYS.jumpV; },
    duck() { if (p.air) p.vh = Math.min(p.vh, -16); p.duck = PHYS.duckT; p.jumpBuf = 0; },
  };
  while (p.t < maxT) {
    while (-gi * CH > p.z - 160) add(gi++);
    for (const o of obs) if (o.g && o.moving && p.z - o.z < 80 && o.z - o.z0 < 11) { o.z += o.gv * dt; o.u = laneU(o.lane, o.z); }
    for (const o of obs) if (o.team && p.z - o.z < PHYS.teamStart) { o.active = true; o.z += PHYS.REINDEER_SPEED_FACTOR * p.v * dt; }
    const view = [];
    for (const o of obs) {
      const dz = p.z - o.z; if (dz < (o.team ? -PHYS.teamLen - 3 : o.mach ? -(o.runEnd || 6) - 4 : -6) || dz > (o.team ? 200 : PHYS.sight + 5)) continue;   // a team is beside you for its whole length
      if (o.mach) { const mv = machineView(o, p); if (mv) view.push(mv); continue; }
      if (o.team) { const bellDist = PHYS.sight + (o.intro ? GRAM.rWarnIntro : GRAM.rWarn) * p.v * (1 + PHYS.REINDEER_SPEED_FACTOR);   // the bell tells you the lane before you see it
        if (dz > -PHYS.teamLen - 2 && dz < bellDist) view.push({ key: o, heard: true, z: o.z, zEnd: o.z - PHYS.teamLen - 1, lanes: [o.lane], kind: 'B', vrel: o.active ? PHYS.REINDEER_SPEED_FACTOR * p.v : 0 }); continue; }
      if (o.g) view.push({ key: o, z: o.z + 2.9, zEnd: o.z - 2, lanes: [o.lane], kind: 'B', vrel: o.moving && p.z - o.z < 80 && o.z - o.z0 < 11 ? o.gv : 0 });
      else view.push({ key: o, z: o.z, lanes: lanesCovered(o.u, o.w || o.r, o.z), kind: o.block ? 'B' : o.log ? 'L' : o.duck ? 'H' : 'B' });
    }
    // spectacle stretches: take the speed arrows; before the long jump, pick the bridge if you are too slow
    let hold = false;
    const sl = gen.spList.find(q => q.type !== 'halfpipe' && p.dist > q.d0 && p.dist < (q.gate ?? q.b1));
    if (sl) {
      let st = spSt.get(sl.n); if (!st) spSt.set(sl.n, st = { skip: new Map() });
      let want = null, until = 60;
      if (sl.type === 'hopp' && p.dist > sl.gate - 24) {
        if (st.choice === undefined) st.choice = p.v + (B.human ? gauss(B.rng) * .8 : 0) >= sl.vClear + (B.human ? .1 : .5) ? 'side' : 'bridge';
        want = st.choice === 'bridge' ? 0 : p.lane !== 0 ? p.lane : (st.side || 1);
      } else {
        const nd = sl.pads.find(q => q.d > p.dist - .6);
        if (nd) {
          until = nd.d - p.dist + 5;
          const row = sl.pads.filter(q => q.d === nd.d), pick = row.find(q => q.lane === p.lane) || row.sort((a, b) => Math.abs(a.lane - p.lane) - Math.abs(b.lane - p.lane))[0];
          if (!st.skip.has(nd.d)) st.skip.set(nd.d, B.human && B.rng() < (B.name === 'human' ? .15 : .07));
          if (!st.skip.get(nd.d)) { want = pick.lane; if (pick.lane) st.side = pick.lane; }
        }
      }
      const blocked = want !== null && view.some(v => v.lanes.includes(want) && p.z - (v.zEnd ?? v.z) > -2 && p.z - v.z < until);   // never steer into something that stands before the arrow
      hold = want !== null && !blocked;
      if (want !== null && !blocked && want !== p.lane && (!B.human || p.t >= B.busyT)) { act.lane(Math.sign(want - p.lane)); if (B.human) B.busyT = p.t + B.swipeGap; }
    }
    botThink(B, { lane: p.lane, z: p.z, v: p.v, air: p.air, duck: p.duck, now: p.t, laneMoving: false }, view, hold ? { ...act, lane() {} } : act);
    if (window.__trace && Math.abs(p.dist - window.__trace.at) < 70 && step % 1 === 0) window.__trace.out.push(Math.round(p.dist) + ' L' + p.lane + ' [' + B.dbgS + '] | ' + view.filter(v => p.z - v.z < 75).map(v => v.kind + v.lanes.join('/') + '@' + (p.z - v.z).toFixed(0) + (v.vrel ? 'm' : '') + (v.zEnd !== undefined ? '~' + (p.z - v.zEnd).toFixed(0) : '')).join(' '));
    // movement, same constants as the game
    if (!spHold(spSlotS(seed, lvId, Math.max(0, Math.floor(p.dist / SPX.every))), p.dist)) p.boost = Math.max(0, p.boost - SPX.padDecay * dt);
    p.v = damp(p.v, PHYS.speedAt(p.dist, zoneW(p.z), lv) + p.boost, PHYS.accel, dt);
    const prevD = p.dist;
    p.z -= p.v * dt; p.dist += p.v * dt;
    for (const q of padL) if (!q.hit && prevD < q.d && p.dist >= q.d && q.lane === p.lane && p.h < 1.2) { q.hit = true; p.boost = Math.min(SPX.padMax, p.boost + SPX.padBoost); p.v = Math.min(p.v + SPX.padBoost, Math.max(p.v, PHYS.speedAt(p.dist, zoneW(p.z), lv) + SPX.padMax)); spS.pads++; }
    for (const q of gen.spList) {
      if (prevD < q.b1 && p.dist >= q.b1) { if (q.type === 'halfpipe') spS.pipes++; if (q.type === 'bob') spS.bobs++; }
      if (q.gate === undefined || !(prevD < q.gate && p.dist >= q.gate)) continue;
      let fail = false;
      if (q.type === 'loop') { spS.loops++; if (p.v < q.need) { spS.loopFail++; fail = 'for treg i loopen'; } }
      else { spS.jumps++; if (p.lane === 0) spS.jumpBridge++; else if (p.v < q.vClear) { spS.jumpFail++; fail = 'plask i bekken'; } else spS.jumpSide++; }
      if (fail && !(p.inv > 0 || p.t < 10)) {
        const caught = p.t - p.lastHitT < PHYS.stumbleWin; p.lastHitT = p.t; p.inv = PHYS.invT; p.v *= PHYS.crashSlow;
        hits.push({ kind: fail, chunk: q.id, dist: p.dist | 0, visible: null });
        if (caught) return { seed, dist: p.dist, t: p.t, died: true, cause: fail, hits, gen: gen.stats, ...finish(true) };
      }
    }
    while (sp < seq.length && seq[sp].d <= p.dist) seq[sp++].v = p.v;
    p.lat = laneU(p.lane, p.z);   // collision follows the logical lane
    if (p.q && Math.abs(p.lat - laneU(p.lane, p.z)) < laneW(p.z) * .2) { const q = p.q; p.q = 0; act.lane(q); }
    if (p.duck > 0 && p.duck - dt <= 0) p.duckEndT = p.t;
    p.duck = Math.max(0, p.duck - dt); p.jumpBuf = Math.max(0, p.jumpBuf - dt); p.dk = damp(p.dk, p.duck > 0 ? 1 : 0, 16, dt);
    if (FEATURES.groomerRoofs) roofStep(p, p.v, dt, mach);
    if (p.onRoof || p.climbT >= 0) usedRoof = true;
    if (p.air) { p.vh -= PHYS.gravity * dt; p.h += p.vh * dt; const gh = roofGround(p, mach); if (p.h <= gh) { p.h = gh; p.air = false; p.onRoof = gh > 0; p.soft = false; p.landT = p.t; if (p.jumpBuf > 0) { p.jumpBuf = 0; act.jump(); } } }
    p.inv -= dt; p.t += dt;
    const ps = { climbing: p.climbT >= 0, lat: p.lat, z: p.z, h: p.h, air: p.air, dk: p.dk, duck: p.duck, now: p.t, landT: p.landT, duckEndT: p.duckEndT, jumpBuf: p.jumpBuf };
    for (const o of obs) {
      if (o.done) continue;
      const dz = p.z - o.z; if (o.seenT === undefined && dz > 0 && dz < PHYS.sight) o.seenT = p.t;
      if (o.mach && o.ramp && dz < 0) hadRamp = true;
      if (o.team && !o.nap && o.z - 9 > p.z && Math.abs(o.lane - p.lane) === 1 && p.h < 2.6) { o.nap = true; nappet++; }
      if (!(o.mach ? machineHits(o, ps) : o.team ? teamHits(o, ps) : o.g ? groomerHits(o, ps) : obstacleHits(o, ps))) continue;
      o.done = true;
      if (p.inv > 0 || p.t < 10) continue;   // warm-up: you cannot fall in the first 10 s
      const caught = p.t - p.lastHitT < PHYS.stumbleWin; p.lastHitT = p.t; p.inv = PHYS.invT; p.v *= PHYS.crashSlow;
      hits.push({ kind: o.kind, chunk: o.chunk, dbg: (o.lane ?? "") + "/" + p.lane + " dz" + (o.z - p.z).toFixed(1) + " h" + p.h.toFixed(1), dist: p.dist | 0, visible: o.seenT !== undefined ? +(p.t - o.seenT).toFixed(2) : null });
      if (caught) return { seed, dist: p.dist, t: p.t, died: true, cause: o.kind, hits, gen: gen.stats, ...finish(true) };
    }
    if (++step % 30 === 0) { obs = obs.filter(o => o.z < p.z + 12 + (o.team ? PHYS.teamLen : o.mach ? (o.runEnd || 6) : 0)); mach = mach.filter(o => o.z < p.z + 12 + (o.runEnd || 6)); }
  }
  return { seed, dist: p.dist, t: p.t, died: false, cause: null, hits, gen: gen.stats, ...finish(false) };
}
async function runHeadless() {
  document.body.innerHTML = '<pre id="hl" style="position:fixed;inset:0;margin:0;padding:16px;overflow:auto;background:#0b1020;color:#cfe;font:12px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap"></pre>';
  const out = document.getElementById('hl'), lvId = URLP.lv || 'park', runs = URLP.runs, maxT = URLP.maxT;
  LV = LEVELS[lvId]; PP = LV.path;
  const bots = URLP.bot === 'all' ? ['expert', 'normal', 'human', 'ovet'] : URLP.bot === 'people' ? ['human', 'ovet'] : URLP.bot && URLP.bot !== 'both' ? URLP.bot.split(',') : ['expert', 'normal'];
  const lib = chunkLib(lvId);
  const report = { level: lvId, runs, maxT, chunks: { valid: lib.all.length, invalid: lib.bad, joints: chunkJoints(lvId) }, phys: { laneChangeT: PHYS.laneChangeT, airT: +PHYS.airT.toFixed(2), duckT: PHYS.duckT, grace: PHYS.grace, sight: PHYS.sight, hit: PHYS.hit }, bots: {} };
  const t0 = performance.now();
  for (const b of bots) {
    const res = [];
    for (let i = 0; i < runs; i++) {
      res.push(simRun(hash2(20261119, i) | 1, lvId, b, maxT));
      if (i % 20 === 19) { out.textContent = `Kjører ${b}: ${i + 1}/${runs}  (${((performance.now() - t0) / 1000).toFixed(0)} s)`; await new Promise(r => setTimeout(r, 0)); }
    }
    const d = res.map(r => r.dist).sort((a, b) => a - b), died = res.filter(r => r.died);
    const causes = {}, allHits = {}, vis = [];
    for (const r of died) causes[r.cause] = (causes[r.cause] || 0) + 1;
    for (const r of res) for (const h of r.hits) { allHits[h.kind] = (allHits[h.kind] || 0) + 1; if (h.visible != null) vis.push(h.visible); }
    const g = res.reduce((a, r) => ({ rows: a.rows + r.gen.rows, chunks: a.chunks + r.gen.chunks, resample: a.resample + r.gen.resample, slackJoints: a.slackJoints + r.gen.slackJoints, fallback: a.fallback + r.gen.fallback }), { rows: 0, chunks: 0, resample: 0, slackJoints: 0, fallback: 0 });
    const byChunk = {}; for (const r of died) byChunk[r.chunk] = (byChunk[r.chunk] || 0) + 1;
    report.bots[b] = {
      avgDist: Math.round(d.reduce((a, x) => a + x, 0) / d.length), medianDist: Math.round(d[d.length >> 1]), minDist: Math.round(d[0]),
      died: died.length, survivedToMaxT: res.length - died.length, avgTime: +(res.reduce((a, r) => a + r.t, 0) / res.length).toFixed(1),
      deathCauses: causes, allHits, avgVisibleBeforeHit: vis.length ? +(vis.reduce((a, x) => a + x, 0) / vis.length).toFixed(2) : null,
      generator: { chunks: g.chunks, rows: g.rows, rejectedTries: g.resample, jointsWithSlack: g.slackJoints, emptyFallbacks: g.fallback },
      ruleBreaks: res.reduce((a, r) => a + r.breaks, 0), ruleBreakList: res.filter(r => r.breaks).slice(0, 5).map(r => ({ seed: r.seed, list: r.breakList })),
      avgDeathTime: died.length ? +(died.reduce((a, r) => a + r.t, 0) / died.length).toFixed(1) : null,
      diedBefore500: died.filter(r => r.dist < 500).length,
      deathChunks: Object.entries(byChunk).sort((a, b) => b[1] - a[1]).slice(0, 5),
      roofUse: (() => { const w = res.filter(r => r.hadRamp); return { runsWithRamp: w.length, usedRoof: w.filter(r => r.usedRoof).length, share: w.length ? +(w.filter(r => r.usedRoof).length / w.length).toFixed(2) : null }; })(),
      nappet: res.reduce((a, r) => a + r.nappet, 0),
      spektakel: res.reduce((a, r) => { for (const k in r.sp) a[k] = (a[k] || 0) + r.sp[k]; return a; }, {}),
      hitChunks: (() => { const m = {}; for (const r of res) for (const h of r.hits) m[h.chunk] = (m[h.chunk] || 0) + 1; return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 5); })(),
      deaths: died.map(r => ({ seed: r.seed, dist: Math.round(r.dist), t: Math.round(r.t), cause: r.cause, chunk: r.chunk })),
      medianTimeToCaught: (() => { const ts = res.map(r => r.died ? r.t : Infinity).sort((a, b) => a - b), m = ts[ts.length >> 1]; return m === Infinity ? '> ' + maxT + ' s' : Math.round(m); })(),
      hitList: res.flatMap(r => r.hits.map(h => ({ seed: r.seed, dist: h.dist, kind: h.kind, visible: h.visible }))),
    };
  }
  report.seconds = +((performance.now() - t0) / 1000).toFixed(1);
  window.__report = report;
  out.textContent = JSON.stringify(report, null, 2);
  console.log('[headless]', JSON.stringify(report));
}
/* face-local coordinates + material id per vertex, so brick, planks and plaster can be drawn in the shader */
function houseAttr(geo, map) {
  const g = geo.attributes, n = g.position.count, a = new Float32Array(n * 3), keys = map.map(([hex, k]) => { const q = new THREE.Color(hex); return [q.r, q.g, q.b, k]; });
  for (let i = 0; i < n; i++) {
    const x = g.position.getX(i), y = g.position.getY(i), z = g.position.getZ(i), nx = Math.abs(g.normal.getX(i)), ny = Math.abs(g.normal.getY(i)), nz = Math.abs(g.normal.getZ(i)); let k = 0;
    for (const q of keys) if (Math.abs(g.color.getX(i) - q[0]) + Math.abs(g.color.getY(i) - q[1]) + Math.abs(g.color.getZ(i) - q[2]) < .01) k = q[3];
    if (ny > nx && ny > nz) { a[i * 3] = x; a[i * 3 + 1] = z; } else if (nx > nz) { a[i * 3] = z; a[i * 3 + 1] = y; } else { a[i * 3] = x; a[i * 3 + 1] = y; }
    a[i * 3 + 2] = k;
  }
  geo.setAttribute('aB', new THREE.BufferAttribute(a, 3)); return geo;
}
const logProto = PROP('log') || merge([P_(new THREE.CylinderGeometry(.42, .46, 5.3, 10), 0x4a3220, 0, .4, 0, 0, 0, Math.PI / 2), P_(new THREE.CylinderGeometry(.43, .43, .06, 10), 0xc9a878, 2.66, .4, 0, 0, 0, Math.PI / 2),
  P_(new THREE.CylinderGeometry(.43, .43, .06, 10), 0xc9a878, -2.66, .4, 0, 0, 0, Math.PI / 2), P_(new THREE.BoxGeometry(5.1, .16, .5), C.snow, 0, .82, 0)]);
const PROTO = {
  conifer: [0, 1, 2].map(makeConifer), bare: [0, 1, 2].map(makeBare),
  lamp: PROP('lamp') || makeLamp(), bench: PROP('bench') || makeBench(), snowman: makeSnowman(), rock: makeRock(),
  house: [[0x5b2e25, 0x2a4a2e], [0x4a3530, 0x6a1d18], [0x63392b, 0x1f2f4a]].map(a => houseAttr(makeHouse(...a), [[a[0], 1], [0x6a4a3a, 4]])),
  chalet: [[0xdcd3c2, 0x5a3a21, 0x2c5a3a], [0xd6cbb6, 0x4a2f1c, 0x7a2a22], [0xe2dccf, 0x63432a, 0x2a3f5e]].map(a => houseAttr(makeChalet(...a), [[a[0], 3], [a[1], 2], [0x5d5853, 4], [0x5e5a56, 4]])),
  church: PROP('church') || houseAttr(makeChurch(), [[0xe4ddcf, 3]]), lampWood: PROP('lampWood') || makeLampWood(),
  spruce: [0, 1].map(v => makeConifer(v + 1).scale(.85, 1.45, .85)),
};
const flagProto = PROP('flag') || merge([P_(new THREE.CylinderGeometry(.03, .03, 1.3, 5), C.iron, 0, .65, 0), P_(new THREE.ConeGeometry(.22, .5, 3), 0xd23b2b, .18, 1.1, 0, 0, 0, -Math.PI / 2, 1, 1, .2)]);

/* ================================================================
   Shared FX materials
================================================================ */
const lampGlowMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xffc27a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
const lampCoreMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(4, 3.1, 2.1), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
const coneGeo = new THREE.CylinderGeometry(.2, 2.3, 3.3, 24, 1, true).translate(0, -1.65, 0);
const coneMat = new THREE.ShaderMaterial({
  uniforms: { uCol: { value: new THREE.Color().setRGB(1, .6, .28).multiplyScalar(.24) } },
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
    void main(){ vUv=uv; vec4 mv=modelViewMatrix*vec4(position,1.); vV=mv.xyz; vN=normalize(normalMatrix*normal); gl_Position=projectionMatrix*mv; }`,
  fragmentShader: `uniform vec3 uCol; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
    void main(){ float f=abs(dot(normalize(vN),normalize(-vV)));
      float uy=clamp(vUv.y,0.,1.); float a=pow(clamp(f,0.,1.),2.2)*mix(.06,1.,pow(uy,1.6))*smoothstep(0.,.5,uy);
      a*=(1.-smoothstep(45.,150.,-vV.z))*smoothstep(1.,5.,-vV.z);
      gl_FragColor=vec4(uCol,a); }`
});
const trailMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
const poolGeo = new THREE.PlaneGeometry(12, 12).rotateX(-Math.PI / 2);
const poolMat = new THREE.MeshBasicMaterial({ map: glowTex, color: 0xff9447, transparent: true, opacity: .8, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
const fairyMat = new THREE.PointsMaterial({ color: new THREE.Color().setRGB(2.4, 2.4, 2.4), size: .55, map: glowTex, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true });
const blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const blobMat = new THREE.MeshBasicMaterial({ map: dotTex, color: 0x050a1a, transparent: true, opacity: .26, depthWrite: false });
const snowMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: snowTex, vertexColors: true, roughness: .92, metalness: 0 });
snowMat.onBeforeCompile = sh => {
  sh.vertexShader = 'varying vec3 vWP;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vWP=(modelMatrix*vec4(transformed,1.)).xyz;');
  sh.fragmentShader = 'varying vec3 vWP;\n' + sh.fragmentShader.replace('#include <opaque_fragment>',
    `{ vec3 vd=normalize(cameraPosition-vWP); vec3 cell=floor(vWP*55.)+floor(vd*14.)*7.;
       float h=fract(sin(dot(cell,vec3(12.9898,78.233,37.719)))*43758.5453);
       float dd=length(cameraPosition-vWP);
       float g=step(.9975,h)*smoothstep(2.5,6.,dd)*(1.-smoothstep(8.,30.,dd));
       float lit=dot(outgoingLight,vec3(.333));
       outgoingLight+=vec3(.95,.97,1.1)*g*(lit*3.5+.2); }
     #include <opaque_fragment>`);
};
const snowLegacy = snowMat.onBeforeCompile;
const FAIRY = [0xff4a3a, 0x3cff7a, 0xffc94a, 0x4aa8ff, 0xff7ad9].map(h => new THREE.Color(h));

/* ================================================================
   World chunks
================================================================ */
/* winter houses: facades dressed in Blender. If the files are missing, the old hand-built houses are used.
   models/houses.js (6.5 MB) is not in index.html any more: loadArch() fetches it and builds ARCH, as part of loadAllPacks() (72-ui-input) in the
   background after boot. startGame() waits for it, so a played world always has the facade houses. Only the title-screen preview, built before
   ARCH exists, uses the old houses, and startGame rebuilds the world. */
let ARCH = null, archTried = false, archAsked = null;
function loadArch() {
  if (archTried) return Promise.resolve();
  return archAsked || (archAsked = loadScript('models/houses.js').then(() => {
    if (window.SNOWFX_ARCH && window.HOUSES_PACK) ARCH = window.SNOWFX_ARCH.create(THREE, renderer);
  }).catch(e => { console.warn('[arch] using the old houses', e); }).then(() => { archTried = true; }));
}
const CH = 40, NCH = 8, TERR = [[48, 20], [64, 26], [92, 40]];
/* the snow surface drawn by SnowFX: the same ground, but the valley sides carry on into hills instead of ending in a straight edge */
function terrH(u, z) {
  if (PICK || LV.id === 'tirol' || (isLofoten() && u < 0) || Math.abs(u) <= 32) return gYT(u, z);
  if (LV.id === 'floyen' && u < 0) {   // the left side: hills in the forest, a falling slope at the views, flat water by the harbour
    const a_ = -u - 32, N_ = window.SNOWFX.vnoise, base = gYT(-32, z), hills = base + (34 * (1 - Math.exp(-a_ / 24)) + a_ * (.10 + (N_(u * .045 + 7, z * .021) - .5) * .95)) * .26 * (1 - zss(1170, 1230, -z));
    return lerp(lerp(hills, base - a_ * .42, zss(0, 1, flOpen(-z))), cy(z) - 2.9, zss(1360, 1432, -z));
  }
  if (LV.id === 'dolomittene' && u < 0) {   // the left side: bare hills far out, a falling slope where you look at the towers
    const a_ = -u - 32, N_ = window.SNOWFX.vnoise, base = gYT(-32, z), hills = base + (34 * (1 - Math.exp(-a_ / 24)) + a_ * (.10 + (N_(u * .045 + 7, z * .021) - .5) * .95)) * .26;
    return lerp(hills, base - a_ * .42, zss(0, 1, dlOpen(-z)));
  }
  if (LV.id === 'grindelwald' && u > 0) {   // the right side: hills far out, a falling slope where you look at the Eiger
    const a_ = u - 32, N_ = window.SNOWFX.vnoise, base = gYT(32, z), hills = base + (34 * (1 - Math.exp(-a_ / 24)) + a_ * (.10 + (N_(u * .045 + 7, z * .021) - .5) * .95)) * .26 * (1 - zss(1780, 1840, -z));
    return lerp(hills, base - a_ * .42, zss(0, 1, gwOpen(-z)));
  }
  if (LV.id === 'zermatt' && u < 0) {   // the left side: hills far out, a falling slope where you look at the mountain
    const a_ = -u - 32, N_ = window.SNOWFX.vnoise, base = gYT(-32, z), hills = base + (34 * (1 - Math.exp(-a_ / 24)) + a_ * (.10 + (N_(u * .045 + 7, z * .021) - .5) * .95)) * .26 * (1 - zss(1100, 1160, -z));
    return lerp(hills, base - a_ * .42 * (1 - zmLake(-z)), zss(0, 1, zmOpen(-z)));
  }
  if (LV.id === 'trollstigen') return gYT(Math.sign(u) * 32, z) - (Math.abs(u) - 32) * 1.1;   // falls away: the next stretch of road lies below
  const sd = Math.sign(u), a = Math.abs(u) - 32, N = window.SNOWFX.vnoise, open_ = LV.id === 'hoppbakken' || LV.id === 'niseko' || LV.id === 'grindelwald' || LV.id === 'zermatt' || LV.id === 'dolomittene' ? .3 : LV.id === 'floyen' ? .26 * (1 - zss(1170, 1230, -z)) : 1;   // Hoppbakken: low valley sides, so the two jumps on the horizon show
  return gYT(sd * 32, z) + (34 * (1 - Math.exp(-a / 24)) + a * (.10 + (N(u * .045 + 7, z * .021) - .5) * .95)) * open_ + (N(u * .13, z * .09) - .5) * Math.min(5, a * .22);
}
const chunkMap = new Map();
/* the height of the snow SnowFX actually draws, beside the run too (banks of drifted snow, and the hills further out) */
function drawnY(u, z, hw = halfW(z), sh = spH(u, z, true)) {
  const drift = LV.id === 'trollstigen' ? 0 : LV.id === 'zermatt' || LV.id === 'grindelwald' || LV.id === 'dolomittene' ? .35 : LV.id !== 'floyen' ? 1 : (u > 0 && -z < 440) || (u < 0 && (flOpen(-z) > .05 || -z > 1396)) ? 0 : .3;   // Fløyen: no drifts over the rails and the decks
  return terrH(u, z) + window.SNOWFX.drift(u, z, hw, sh) * drift;
}
let runSalt = 12345;
let difficultyOn = false; // in-game spawns only during play

/* ---- Lofoten: the sea, the cabins on stilts standing in it, quays, boats, racks of drying fish and a beacon now and then ---- */
/* models/lofoten.js (1.4 MB), hoppbakken.js (0.8 MB), floyen.js (1.3 MB) and fjell.js (0.5 MB) are not in index.html any more: they are fetched
   in the background as soon as the game is up (end of 91-post-loop-snowfx) and startGame() waits for them if a course is started before they
   are in. They serve several courses (finish portal, fans, boat, market stalls, rails, cliffs), not just the one they are named after, so they
   cannot wait for one course. LOF / HOPP / FLOY / FJELL stay null until the packs are in (every user already copes with null). */
let LOF = null, HOPP = null, FLOY = null, FJELL = null, baseModelsReady = false, baseModelsAsked = null;
const packProxy = name => new Proxy({}, { get: (c, k) => c[k] || (window[name] && window[name][k] ? (c[k] = packedGeo(window[name][k])) : null) });
function loadBaseModels() {
  if (baseModelsReady) return Promise.resolve();
  return baseModelsAsked || (baseModelsAsked = Promise.all(['lofoten', 'hoppbakken', 'floyen', 'fjell'].map(n => loadScript(`models/${n}.js`))).then(() => {
    if (window.LOFOTEN_PACK) LOF = packProxy('LOFOTEN_PACK');
    if (window.HOPP_PACK) HOPP = packProxy('HOPP_PACK');
    if (window.FLOYEN_PACK) FLOY = packProxy('FLOYEN_PACK');
    if (window.FJELL_PACK) FJELL = packProxy('FJELL_PACK');   // the mountain pieces from Blender (tools/blender/fjell.py)
  }).catch(e => { console.warn('[base models] would not load, courses build without them', e); }).then(() => { baseModelsReady = true; }));
}
const lofWinMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color().setRGB(2.6, 2.2, 1.7) });
/* Lofoten v2: soft, rounded models + the two baked mountains (tools/blender/lofoten2.py -> models/lofoten2.js), loaded when the course is ridden.
   Without them the course still builds with the old models. */
let LOF2 = null, lof2Asked = null;
function loadLofoten2() {
  if (LOF2) return Promise.resolve();
  return lof2Asked || (lof2Asked = loadScript('models/lofoten2.js').then(() => {
    LOF2 = new Proxy({}, { get: (c, k) => c[k] || (window.LOFOTEN2_PACK && window.LOFOTEN2_PACK[k] ? (c[k] = packedGeo(window.LOFOTEN2_PACK[k])) : null) });
  }).catch(e => { lof2Asked = null; console.warn('[lofoten2] the models would not load', e); }));
}
const LOF_SWAP = { rocksA: 'steinGrp1', rocksB: 'steinGrp2' };   // old names -> the soft models
const lofFlash = [];   // lighthouse lamps that pulse
const seaTime = { value: 0 };
const seaMat = new THREE.MeshStandardMaterial({ color: 0x071a2e, roughness: .12, metalness: .7 });
seaMat.onBeforeCompile = sh => {
  sh.uniforms.uSea = seaTime;
  sh.vertexShader = 'varying vec3 vSeaW;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n vSeaW = (modelMatrix * vec4(transformed, 1.)).xyz;');
  sh.fragmentShader = 'uniform float uSea; varying vec3 vSeaW;\n' + sh.fragmentShader
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
    { vec2 q = vSeaW.xz;   // slow swell and quick ripples
      float a = sin(q.x * .34 + uSea * .9) + sin(q.y * .21 - uSea * .7 + q.x * .13), b = sin(q.x * 1.7 - uSea * 2.1 + q.y * .6) + sin(q.y * 1.35 + uSea * 1.7 - q.x * .4);
      normal = normalize(normal + (viewMatrix * vec4(a * .045 + b * .035, 0., sin(q.y * .5 + uSea) * .04 + b * .03, 0.)).xyz); }`)
    .replace('#include <opaque_fragment>', `{ vec2 q = vSeaW.xz;   // the northern lights lying on the water: wide soft pools, broken by the swell, never a regular pattern
      float pool = max(0., sin(q.x * .031 + 1.7) * sin(q.y * .017 - uSea * .08 + q.x * .011) + .45 * sin((q.x + q.y) * .047 + uSea * .1));
      float shim = .72 + .28 * sin(q.y * .83 + sin(q.x * .29 + q.y * .13) * 1.6 + uSea * 1.3) * sin(q.x * .41 - q.y * .19 - uSea * .9);
      float far = 1. - smoothstep(60., 200., length(vSeaW - cameraPosition));   // calm at a distance, so it cannot shimmer into stripes
      outgoingLight += vec3(.02, .17, .115) * pool * mix(.8, shim, far) + vec3(.008, .02, .045); }
    #include <opaque_fragment>`);
};
function lofotenChunk(chunk, index, z0, parts, fairy, fcol) {
  if (!LOF) return;
  let s = (Math.abs(index * 3571 + runSalt * 7) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);   // its own stream: the course is not touched
  const level = z => cy(z) - SEA, edge = z => halfW(z);
  { // the water: a strip following the run, from under the shore to far out
    const ROWS = 12, us = [4.5, 9, 18, 36, 76, 160, 320], pos = [], idx = [];
    for (let r = 0; r <= ROWS; r++) { const z = z0 - r * CH / ROWS; for (const d of us) pos.push(cx(z) - edge(z) - d, level(z), z); }
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < us.length - 1; c++) { const a = r * us.length + c, b = a + 1, d = a + us.length, e = d + 1; idx.push(a, d, b, b, d, e); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, seaMat); m.userData.own = true; m.receiveShadow = true; chunk.group.add(m);
  }
  const windows = [];
  const ground = (u, z, r = 1.6) => Math.min(drawnY(u, z), drawnY(u - r, z), drawnY(u + r, z), drawnY(u, z - r), drawnY(u, z + r)) - .1;   // drawn snow, not the terrain under it
  const put = (name, x, y, z, ry, sc = 1, tall = 1) => {
    const nn = LOF2 && LOF2[LOF_SWAP[name] || name] ? (LOF_SWAP[name] || name) : null, src = nn ? LOF2 : LOF, key = nn || name;
    const g = src[key]; if (!g) return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(sc, sc * tall, sc));
    parts.push(g.clone().applyMatrix4(M));
    const w = src[key + 'Win']; if (w) windows.push(w.clone().applyMatrix4(M));
  };
  // cabins on stilts out in the water, in little clusters, their long side towards the run
  const village = R() < .62, count = village ? 3 : (R() < .5 ? 1 : 0);
  for (let k = 0; k < count; k++) {
    const z = z0 - 5 - k * (CH - 8) / 3 - R() * 4, d = 9.6 + R() * 3.5 + (k % 2) * 4, u = -(edge(z) + d);
    const kind = ['rorbuRed', 'rorbuRed', 'rorbuOchre', 'rorbuWhite', 'rorbuBig'][(R() * 5) | 0];
    put(kind, cx(z) + u, level(z) + 5.1, z, pathYaw(z) + Math.PI / 2 + (R() - .5) * .5, 1.36 + R() * .16);
    if (k === 1 && R() < .7) put('quay', cx(z) + u + 1.5, level(z) + 3.0, z + 6.2, pathYaw(z) + (R() - .5) * .5);
    if (R() < .45) put('boat', cx(z) + u - 7 - R() * 5, level(z) + .18, z - 3 + R() * 6, R() * 6.28, 1.15);
  }
  if (R() < .5) { const z = z0 - R() * CH; put('boat', cx(z) - edge(z) - 36 - R() * 40, level(z) + .18, z, R() * 6.28, 1.3); }
  // the shore: boulders where the snow meets the water
  for (let k = 0; k < 5; k++) { const z = z0 - (k + R()) * CH / 5, u = -(edge(z) + 5.6 + R() * 2.2); put(R() < .5 ? 'rocksA' : 'rocksB', cx(z) + u, level(z) - .25 + R() * .3, z, R() * 6.28, .9 + R() * .8); }
  for (let k = 0; k < 10; k++) {   // the sound: heaps of snowy rock close on both sides
    const z = z0 - (k + .5) * CH / 10, part = lofPart(-z);
    if (part.id !== 'sundet' || lofHalf(-z) > 10.5) continue;
    for (const sd of [-1, 1]) { const u = sd * (halfW(z) + 1.5 + R() * .8), up = -.15; put(R() < .5 ? 'rocksA' : 'rocksB', cx(z) + u, gY(u, z) + up, z + (R() - .5) * 2, R() * 6.28, .85 + R() * .75); }
  }
  for (const [sd_, su] of SKERRIES) {   // an island in the middle of the run: solid, so choose your side
    if (-sd_ > z0 || -sd_ <= z0 - CH) continue;
    const z = -sd_;
    for (const [du, dz, sc, tall] of [[0, 0, 1.05, 2.5], [-.8, 2.7, .75, 1.7], [.7, -2.8, .8, 1.9]]) put(du < 0 ? 'rocksB' : 'rocksA', cx(z + dz) + su + du, gY(su + du, z + dz) - .15, z + dz, (du * 1.7 + sd_) % 6.28, sc, tall);   // tall, so you see it in time; no wider than what you can hit
    { const f = flagProto.clone(); xf(f, cx(z) + su, gY(su, z) + 1.9, z, 0, 0, 0, 1.5); parts.push(f); const top = new THREE.Vector3(cx(z) + su, gY(su, z) + 4.4, z);
      const lamp = new THREE.Sprite(lampGlowMat); lamp.position.copy(top); lamp.scale.setScalar(2.6); chunk.group.add(lamp); }
    if (difficultyOn) for (const [du, dz] of [[0, 0], [-1.6, .4], [1.6, -.4], [-.6, 3], [.5, -3.1]]) chunk.colliders.push({ z: z + dz, u: su + du, r: 1.15, hgt: 9, kind: 'skjær' });
  }
  // a beacon on a skerry
  if (index % 7 === 3) {
    const z = z0 - 18, x = cx(z) - edge(z) - 27;
    put('rocksA', x, level(z) - .1, z, R() * 6.28, 1.9); put('beacon', x, level(z) + 1.2, z, 0, 1.25);
    const lamp = new THREE.Sprite(lampCoreMat); lamp.position.set(x, level(z) + 6.2, z); lamp.scale.setScalar(2.2); chunk.group.add(lamp);
    const halo = new THREE.Sprite(lampGlowMat); halo.position.copy(lamp.position); halo.scale.setScalar(8); chunk.group.add(halo);
  }
  // on the mountain side: racks of drying fish, and now and then a cabin tucked into the slope
  if (R() < .6) { const z = z0 - 8 - R() * (CH - 14), u = edge(z) + 4.4 + R() * 2.2; put('hjell', cx(z) + u, ground(u, z, 3) + .2, z, pathYaw(z) + Math.PI / 2 + (R() - .5) * .25); }
  if (R() < .28) { const z = z0 - 6 - R() * (CH - 12), u = edge(z) + 8.5 + R() * 4; put(R() < .6 ? 'rorbuRed' : 'rorbuOchre', cx(z) + u, ground(u, z, 3) + 1.0, z, pathYaw(z) - Math.PI / 2 + (R() - .5) * .3, 1.1); }
  if (LOF2) {   // v2: more built detail, in a second random stream of its own (the stream above is untouched)
    let s2 = (Math.abs(index * 7919 + runSalt * 13) % 2147483646) + 1; const R2 = () => (s2 = (s2 * 16807) % 2147483647, (s2 - 1) / 2147483646);
    const id = lofPart(-z0 + 100).id, mid = z0 - CH / 2;
    if (id === 'vaer') for (let k = 0; k < 16; k++) {   // the quay: you ride along a timber boardwalk with lamps, crates and the cabins behind it
      const z = z0 - 7 - k * 12.3; if (z < z0 - CH + 4) break;
      const u = -(edge(z) + 6.4); put('kai', cx(z) + u, level(z) + 2.35, z, pathYaw(z) + Math.PI / 2, 1);
    }
    if (id !== 'sundet') for (let k = 0; k < 2; k++) {   // fence in front of what stands on the slope, and a signpost
      const z = z0 - 20 - k * 90 - R2() * 20, u = edge(z) + 1.7 + R2() * .5;
      if (R2() < .6) put('gjerde', cx(z) + u, ground(u, z, 3) + .05, z, pathYaw(z) + Math.PI / 2, 1);
    }
    { const z = z0 - 60 - R2() * 60, u = edge(z) + 1.3; if (R2() < .85) put('skilt', cx(z) + u, ground(u, z, .6), z, pathYaw(z) + .55 + R2() * .3, 1.15); }
    if (R2() < .45) { const z = z0 - 30 - R2() * 120, u = -(edge(z) + 4.6 + R2() * 1.5); put('boatTurned', cx(z) + u, ground(u, z, 2.4) + .55, z, pathYaw(z) + Math.PI / 2 + (R2() - .5) * .3, 1.05); }
    if (id !== 'vaer' && R2() < .5) { const z = z0 - 20 - R2() * 150, u = edge(z) + 2.6 + R2() * 1.2; put('lager', cx(z) + u, ground(u, z, 1.4), z, pathYaw(z) + 1.3 + R2() * .6, 1.1); }
    const zf = -1255;   // the lighthouse out on its rock at the end of the mole: you ride straight towards its light
    if (zf <= z0 && zf > z0 - CH) {
      const u = -(edge(zf) + 27), x = cx(zf) + u, y = level(zf) + .15; put('fyr', x, y, zf, pathYaw(zf) + Math.PI / 2 + .35, 1.5);
      const core = new THREE.Sprite(lampCoreMat), halo = new THREE.Sprite(lampGlowMat), top = new THREE.Vector3(x, y + 1.5 * 6.6, zf);
      core.position.copy(top); halo.position.copy(top); core.scale.setScalar(5); halo.scale.setScalar(22); chunk.group.add(halo, core); lofFlash.push({ core, halo });
    }
  }
  lofDense(chunk, index, z0, put, ground, level, edge, fairy, fcol, parts, windows);
  if (windows.length) { const m = new THREE.Mesh(merge(windows), lofWinMat); m.userData.own = true; chunk.group.add(m); windows.forEach(g => g.dispose()); }
}
const hoppArenaMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .82 });   // floodlit: a little of every colour shines back, whichever way the stand faces
hoppArenaMat.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * .3;'); };
const hoppWinMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color().setRGB(3.2, 3.0, 2.6) });
/* a big kicker: the top is a straight slope (what you ride on), with snow banked up along the sides and a red lip */
function hoppRampGeo(u, z, W, L, H, soft = false) {   // soft: a natural hump of snow, no paint
  const p = [], c = [], snow = new THREE.Color(0xf4f7ff), side = new THREE.Color(0xc9d6f2), red = new THREE.Color(0xd8362c), blue = new THREE.Color(0x2c5fb8);
  const tri = (col, a, b, d) => { const upward = (b.z - a.z) * (d.x - a.x) - (b.x - a.x) * (d.z - a.z) >= 0; for (const q of upward ? [a, b, d] : [a, d, b]) { p.push(q.x, q.y - .04, q.z); c.push(col.r, col.g, col.b); } };
  const quad = (col, a, b, d, e) => { tri(col, a, b, d); tri(col, b, e, d); };
  const N = 10, w = W / 2;
  const row = t => { const zz = z + L / 2 - t * L, h = H * t; return [wpos(u - w - 1.4 * t - .3, zz, 0), wpos(u - w, zz, h), wpos(u + w, zz, h), wpos(u + w + 1.4 * t + .3, zz, 0)]; };
  for (let i = 0; i < N; i++) {
    const a = row(i / N), b = row((i + 1) / N);
    quad(side, a[0], a[1], b[0], b[1]); quad(snow, a[1], a[2], b[1], b[2]); quad(side, a[2], a[3], b[2], b[3]);
    if (!soft) for (const [k, s] of [[1, 1], [2, -1]]) { const lift = q => new THREE.Vector3(q.x, q.y + .1, q.z), in_ = (q, r) => lift(q.clone().lerp(r, .045)); quad(blue, lift(a[k]), in_(a[k], a[3 - k]), lift(b[k]), in_(b[k], b[3 - k])); }
  }
  if (soft) { const lip_ = row(1), under_ = [wpos(u - w - 1.7, z - L / 2 - 1.2, 0), wpos(u - w, z - L / 2 - 1.2, 0), wpos(u + w, z - L / 2 - 1.2, 0), wpos(u + w + 1.7, z - L / 2 - 1.2, 0)]; quad(snow, under_[1], under_[2], lip_[1], lip_[2]); tri(side, under_[0], under_[1], lip_[1]); tri(side, under_[2], under_[3], lip_[2]); }
  const lip = soft ? null : row(1), under = soft ? null : [wpos(u - w - 1.7, z - L / 2, 0), wpos(u - w, z - L / 2, 0), wpos(u + w, z - L / 2, 0), wpos(u + w + 1.7, z - L / 2, 0)];
  if (!soft) {
    quad(side, under[1], under[2], lip[1], lip[2]); tri(side, under[0], under[1], lip[1]); tri(side, under[2], under[3], lip[2]);
    const back = row(.955); const up = q => new THREE.Vector3(q.x, q.y + .12, q.z);
    quad(red, up(back[1]), up(back[2]), up(lip[1]), up(lip[2]));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.computeVertexNormals();
  g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  return g;
}
const hoppSideMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .85, side: THREE.DoubleSide });
const hoppBoards = new Map();
function hoppBoard(m) {   // a little distance board for the last jump
  if (!hoppBoards.has(m)) hoppBoards.set(m, new THREE.MeshBasicMaterial({ map: canvasTex(128, 80, (g, w, h) => { g.fillStyle = m === 40 ? '#c92f26' : '#14233f'; g.fillRect(0, 0, w, h); g.strokeStyle = '#fff'; g.lineWidth = 6; g.strokeRect(3, 3, w - 6, h - 6); g.fillStyle = '#fff'; g.font = '700 52px Georgia,serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(m, w / 2, h / 2 + 3); }) }));
  return new THREE.Mesh(new THREE.PlaneGeometry(1.5, .95), hoppBoards.get(m));
}
function hoppChunk(chunk, index, z0, parts) {
  if (!HOPP) return;
  let s = (Math.abs(index * 4271 + runSalt * 11) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);   // its own stream: the course is not touched
  const arena = [], windows = [], ramps = [];
  const here = z => z <= z0 && z > z0 - CH;
  const put = (name, u, z, ry, y, sc = 1, into = arena) => {
    const g = HOPP[name]; if (!g) return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(cx(z) + u, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(sc, sc, sc));
    into.push(g.clone().applyMatrix4(M));
    const w = HOPP[name + 'Win']; if (w) windows.push(w.clone().applyMatrix4(M));
  };
  for (const j of HOPP_JUMPS) {
    const zc = -(j.d - j.L / 2); if (!here(zc)) continue;
    const u = freeLine(zc), W = j.final ? 8.4 : 7.2;
    chunk.ramps.push({ z: zc, u, w: W, L: j.L, H: j.H, big: true, final: !!j.final });
    ramps.push(hoppRampGeo(u, zc, W, j.L, j.H));
    for (const sd of [-1, 1]) for (const dz of [j.L / 2, -j.L / 2]) { const f = flagProto.clone(), fu = u + sd * (W / 2 + 2.1); xf(f, cx(zc + dz) + fu, gY(fu, zc + dz), zc + dz, 0, 0, 0, 1.5); parts.push(f); }
  }
  const final = HOPP_JUMPS[HOPP_JUMPS.length - 1];
  for (const m of [20, 30, 40, 50, 60]) {   // distance lines across the landing of the last jump, 40 is the red one
    const z = -(final.d + m); if (!here(z)) continue;
    const pos = [], idx = [], N = 30, hw = halfW(z) - .6;
    for (let i = 0; i <= N; i++) { const u = -hw + 2 * hw * i / N; for (const dz of [.16, -.16]) { const q = wpos(u, z + dz, .09); pos.push(q.x, q.y, q.z); } }
    for (let i = 0; i < N; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    const line = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: m === 40 ? 0xe0392c : 0x2c6fd8, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 })); line.userData.own = true; chunk.group.add(line);
    for (const sd of [-1, 1]) { const b = hoppBoard(m); wpos(sd * (halfW(z) + .5), z, 1.25, b.position); b.rotation.y = pathYaw(z) - sd * .35; b.userData.own = true; b.userData.keepGeo = false; chunk.group.add(b); }
  }
  // stands with spectators along every landing, and all round the finish
  for (let k = 0; k < 4; k++) {
    const z = z0 - 5 - k * 10;
    if (!hoppStands(-z)) continue;
    for (const sd of [-1, 1]) { const u = sd * (halfW(z) + 5.8), yaw = pathYaw(z) - sd * Math.PI / 2; put(R() < .5 ? 'standA' : 'standB', u, z, yaw, gY(sd * (halfW(z) + 5.4), z) - .15, 1.06); }
  }
  for (const dz of [6, 34]) for (const sd of [-1, 1]) {   // fans standing by the fence
    const z = z0 - dz; if (!hoppStands(-z) && R() > .16) continue;
    const u = sd * (halfW(z) + 3.1); put('fans', u, z, pathYaw(z) - sd * Math.PI / 2, gY(u, z) - .08);
  }
  { // floodlight masts, taking turns on each side
    const z = z0 - 20, sd = index % 2 ? 1 : -1, u = sd * (halfW(z) + 3.4), y = gY(u, z);
    put('mast', u, z, pathYaw(z) - sd * .55, y - .1);
    const top = new THREE.Vector3(cx(z) + u - sd * .2, y + 12.8, z + .3);
    const halo = new THREE.Sprite(lampGlowMat); halo.position.copy(top); halo.scale.setScalar(10); chunk.group.add(halo);
    const core = new THREE.Sprite(lampCoreMat); core.position.copy(top); core.scale.setScalar(2.1); chunk.group.add(core);
  }
  if (index % 3 === 1 && !nearJump(-z0 + 12, 30, 75) && !hoppStands(-z0 + 12)) { const z = z0 - 12; put('bunting', 0, z, pathYaw(z), gY(0, z) - .1, 1, arena); }
  if (RACE && index === RACE_LEN / CH) put('portal', 0, -RACE_LEN, pathYaw(-RACE_LEN), gY(0, -RACE_LEN) - .1, 1.12);
  if (arena.length) { const m = new THREE.Mesh(merge(arena), hoppArenaMat); m.userData.own = true; m.receiveShadow = true; chunk.group.add(m); arena.forEach(g => g.dispose()); }
  if (ramps.length) { const m = new THREE.Mesh(merge(ramps), hoppSideMat); m.userData.own = true; m.receiveShadow = true; chunk.group.add(m); ramps.forEach(g => g.dispose()); }
  if (windows.length) { const m = new THREE.Mesh(merge(windows), hoppWinMat); m.userData.own = true; chunk.group.add(m); windows.forEach(g => g.dispose()); }
}
/* the landmark: an original jump tower far ahead, with the lights of the town far below */
let hoppFar = null;
/* the second jump on the horizon, lower than the first (models/kollen.js, tools/blender/kollen.py). Loaded only when this course is ridden */
const KOLLEN = { x: 22, y: -1, z: -26, size: 108, yaw: -.62, scale: .66, tilt: -.15, rise: 3 };   // the jump on the horizon, standing down among the firs
// scale: the whole hill with its jump made smaller about its foot; tilt: leaned up towards you, or you would look down on top of it
function addKollen(into) {
  loadScript('models/kollen.js').then(async () => {
    const d = window.KOLLEN, raw = atob(d.glb), buf = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
    const gltf = await new GLTFLoader().parseAsync(buf.buffer, ''); gltf.scene.updateMatrixWorld(true);
    let src = null; gltf.scene.traverse(o => { if (o.isMesh && !src) src = o; });
    const g = src.geometry.clone().applyMatrix4(src.matrixWorld).toNonIndexed(); g.translate(0, d.floor, 0); g.rotateY(KOLLEN.yaw); g.computeVertexNormals();
    // far away and floodlit: the light is painted onto the faces once, so it costs nothing while you ride
    const n = g.attributes.normal, col = new Float32Array(n.count * 3), lx = -.42, ly = .72, lz = .55;
    for (let i = 0; i < n.count; i++) { const k = .5 + .62 * Math.max(0, n.getX(i) * lx + n.getY(i) * ly + n.getZ(i) * lz); col[i * 3] = k * .96; col[i * 3 + 1] = k; col[i * 3 + 2] = k * 1.12; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const map = src.material.map; map.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map, vertexColors: true, color: new THREE.Color().setRGB(.9, .96, 1.18), fog: false }));
    mesh.scale.setScalar(KOLLEN.size); mesh.position.set(KOLLEN.x, KOLLEN.y, KOLLEN.z); mesh.frustumCulled = false; into.add(mesh);
    {   // woods on the flat snow beside the jump (it belongs to the model): each fir is set down on the surface, well clear of the track
      const plain = src.geometry.clone().applyMatrix4(src.matrixWorld); plain.translate(0, d.floor, 0);
      const probe = new THREE.Mesh(plain, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })), ray = new THREE.Raycaster(), from = new THREE.Vector3(), down = new THREE.Vector3(0, -1, 0);
      const track = z => z < -.1 ? lerp(.12, .19, clamp((z + .53) / .43, 0, 1)) : lerp(.19, .33, clamp((z + .1) / .43, 0, 1));   // half the width of the structure
      const spots = { midFar: [], bigFar: [] }, cs = Math.cos(KOLLEN.yaw), sn = Math.sin(KOLLEN.yaw);
      let k = 911; const rn = () => (k = (k * 16807) % 2147483647, (k - 1) / 2147483646);
      for (let i = 0, n = 0; i < 900 && n < (isTouch ? 70 : 120); i++) {
        const side = rn() < .58 ? 1 : -1, z = -.53 + rn() * .84, x = side * (track(z) + .035 + rn() * (.5 - track(z) - .02));
        ray.set(from.set(x, 2, z), down); const hit = ray.intersectObject(probe)[0];
        if (!hit || hit.point.y > .15) continue;
        const kind = rn() < .3 ? 'bigFar' : 'midFar', sc = .85 + rn() * .85;
        spots[kind].push([new THREE.Vector3(KOLLEN.x + (x * cs + z * sn) * KOLLEN.size, KOLLEN.y + hit.point.y * KOLLEN.size - 1.2, KOLLEN.z + (-x * sn + z * cs) * KOLLEN.size), sc]); n++;
      }
      jumpFirs(into, spots);
    }
    const pos = g.attributes.position; let top = 0; for (let i = 1; i < pos.count; i++) if (pos.getY(i) > pos.getY(top)) top = i;
    const at = new THREE.Vector3().fromBufferAttribute(pos, top).multiplyScalar(KOLLEN.size).add(mesh.position);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x7fa2e0, transparent: true, opacity: .3, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })); halo.position.set(KOLLEN.x + 6, KOLLEN.y + 24, KOLLEN.z - 18); halo.scale.set(140, 80, 1); into.add(halo);
    const red = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(3, .5, .35), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })); red.position.copy(at); red.position.y += 1.2; red.scale.setScalar(5); into.add(red);
  }).catch(e => console.warn('[hopp] the second jump on the horizon', e));
}
/* the hill the jump on the horizon stands in. It is laid along the jump itself, covers the edge of the model's base,
   and the snow of the landing runs on down the hillside, so the jump is part of the ground. Local: +z = towards the landing end. */
function addJumpHill(into) {
  const rings = [[0, 1.6], [.6, 1.6], [.97, 1.2], [1.08, -2], [1.22, -10], [1.45, -27], [1.75, -55], [2.2, -125], [2.9, -240]], N = 72, rx = 63, rz = 108;
  const cs = Math.cos(KOLLEN.yaw), sn = Math.sin(KOLLEN.yaw);
  const world = (lx, y, lz) => new THREE.Vector3(KOLLEN.x + lx * cs + lz * sn, KOLLEN.y + y, KOLLEN.z - lx * sn + lz * cs);
  const heightAt = r => { let j = 0; while (j < rings.length - 2 && rings[j + 1][0] < r) j++; const [r0, y0] = rings[j], [r1, y1] = rings[j + 1]; return y0 + (y1 - y0) * clamp((r - r0) / (r1 - r0), 0, 1); };
  const reach = r => Math.min(r, 1.2 + (r - 1.2) * .42);   // further down the slope falls more than it spreads
  const spot = (r, a, y) => { const wob = r > 1 ? 1 + .08 * Math.sin(a * 3 + 1) + .05 * Math.sin(a * 7) : 1; return world(Math.cos(a) * rx * reach(r) * wob, y + (r > 1.1 ? Math.sin(a * 5 + r * 4) * 2 : 0), Math.sin(a) * rz * reach(r) * wob); };
  const pos = [], col = [], idx = [], snow = new THREE.Color(0x9aabd8), mid = new THREE.Color(0x3d4c84), dark = new THREE.Color(0x141d44), c = new THREE.Color();
  let k = 63; const rn = () => (k = (k * 16807) % 2147483647, (k - 1) / 2147483646);
  rings.forEach(([r, y]) => { for (let i = 0; i <= N; i++) { const p = spot(r, i / N * Math.PI * 2, y); pos.push(p.x, p.y, p.z); if (y > -12) c.copy(snow).lerp(mid, clamp(-y / 16, 0, 1)); else c.copy(mid).lerp(dark, clamp((-y - 12) / 44, 0, 1)); const v = .95 + rn() * .1; col.push(c.r * v, c.g * v, c.b * v); } });
  for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i, b = a + 1, d = a + N + 1, e = d + 1; idx.push(a, d, b, b, d, e); }
  const mesh = (p, cl, ix, order = 0) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(cl, 3)); g.setIndex(ix);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide, polygonOffset: !!order, polygonOffsetFactor: -order })); m.frustumCulled = false; into.add(m); };
  mesh(pos, col, idx);
  { // the landing runs on: a groomed strip from the end of the model down the hill, melting into the slope at the bottom
    const p = [], cl = [], ix = [], M = 26, white = new THREE.Color(0xc4d2f2);
    for (let i = 0; i <= M; i++) {
      const t = i / M, r = .78 + t * .92, lz = rz * reach(r), half = 13 + t * 12;
      const y = heightAt(r) + .45 + (r < 1.02 ? .5 : 0);
      c.copy(white).lerp(snow, clamp(t * 1.5, 0, 1)).lerp(mid, clamp((t - .55) * 1.6, 0, 1)).lerp(dark, clamp((t - .82) * 3, 0, 1));
      for (const sd of [-1, -.62, .62, 1]) { const q = world(sd * half, y - (Math.abs(sd) === 1 ? .35 : 0), lz); p.push(q.x, q.y, q.z); const e = Math.abs(sd) === 1 ? .82 : 1; cl.push(c.r * e, c.g * e, c.b * e); }
    }
    for (let i = 0; i < M; i++) for (let s_ = 0; s_ < 3; s_++) { const a = i * 4 + s_, b = a + 1, d = a + 4, e = d + 1; ix.push(a, d, b, b, d, e); }
    mesh(p, cl, ix, 2);
  }
  // the game's own snowy firs round the jump. None on it or in the landing, and in front of it none grows taller than its foot
  const spots = { midFar: [], bigFar: [] };
  const plant = (lx, y, lz, h, sink) => {
    if (Math.abs(lx) < 38 && lz > -118 && lz < 112) return false;      // the jump itself
    if (lz >= 60 && Math.abs(lx) < 26) return false;                   // the landing and the run below it
    const p = world(lx, y - sink, lz), kind = rn() < .35 ? 'bigFar' : 'midFar', tall = (kind === 'bigFar' ? 6.8 : 5.6);
    let s2 = h * 2.35;   // far away: a little larger than life, or they vanish
    if (p.z > KOLLEN.z - 14) { const room = KOLLEN.y + 1 - p.y; if (room < 4) return false; s2 = Math.min(s2, room / (tall * 1.2)); }
    spots[kind].push([p, s2]); return true;
  };
  const few = isTouch ? .55 : 1;   // phones get a thinner wood: from this far it looks much the same
  for (let i = 0, n = 0; i < 1400 && n < 90 * few; i++) {   // beside and behind it, on the flat top
    const r = Math.sqrt(rn()) * .97, a = rn() * Math.PI * 2; if (plant(Math.cos(a) * rx * r, 1.4, Math.sin(a) * rz * r, .85 + rn() * .75, .4)) n++;
  }
  for (let i = 0, n = 0; i < 1600 && n < 250 * few; i++) {   // down the slopes, mostly on the side you see
    const a = rn() < .75 ? rn() * Math.PI : rn() * Math.PI * 2, r = 1.1 + Math.pow(rn(), .85) * .85, wob = 1 + .08 * Math.sin(a * 3 + 1) + .05 * Math.sin(a * 7);
    if (plant(Math.cos(a) * rx * reach(r) * wob, heightAt(r), Math.sin(a) * rz * reach(r) * wob, 1 + rn() * .8, 1.3)) n++;
  }
  for (let i = 0, n = 0; i < 2400 && n < 270 * few; i++) {   // thick woods on the near slopes, most of all down to the right
    const right = rn() < .72, a = right ? rn() * 1.45 : 1.7 + rn() * 1.4, r = .93 + Math.pow(rn(), .9) * .85, wob = 1 + .08 * Math.sin(a * 3 + 1) + .05 * Math.sin(a * 7);
    if (plant(Math.cos(a) * rx * reach(r) * wob + (rn() - .5) * 9, heightAt(r), Math.sin(a) * rz * reach(r) * wob + (rn() - .5) * 9, .9 + rn() * .75, 1.2)) n++;
  }
  jumpFirs(into, spots);
}
function jumpFirs(into, spots) {   // far-away firs: the game's own, in flat evening light
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), turn = new THREE.Euler();
  for (const kind in spots) if (spots[kind].length) for (const part of TREES.kinds[kind] || []) {
    const src = part.m, mat = new THREE.MeshBasicMaterial({ map: src.map || null, vertexColors: !!part.g.attributes.color, alphaTest: src.alphaTest || (src.map ? .5 : 0), side: src.side, fog: false });
    mat.color.copy(src.color || mat.color).multiply(new THREE.Color().setRGB(.52, .62, .92));   // evening light, the same everywhere: it costs next to nothing
    const im = new THREE.InstancedMesh(part.g, mat, spots[kind].length);
    spots[kind].forEach(([p, h], k2) => { q.setFromEuler(turn.set(0, (p.x * 7.3 + p.z) % 6.28, 0)); im.setMatrixAt(k2, m4.compose(p, q, sc.set(h, h * (.9 + (k2 % 5) * .07), h))); });
    im.frustumCulled = false; into.add(im);
  }
}
function updateHoppFar() {
  const show = LV.id === 'hoppbakken' && !PICK && !!HOPP;
  if (!show) { if (hoppFar) hoppFar.visible = false; return; }
  if (!hoppFar) {
    hoppFar = new THREE.Group();
    const pos = [], col = []; let s = 77; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);
    for (let i = 0; i < 700; i++) { const a = R(), x = -260 + 200 * a + (R() - .5) * 70, y = -19 + Math.pow(R(), 1.8) * 17, w = .55 + R() * .6; pos.push(x, y, -12 - R() * 30); const warm = R() < .75; col.push((warm ? 2.2 : .9) * w, (warm ? 1.5 : 1.3) * w, (warm ? .7 : 2.1) * w); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    hoppFar.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, fog: false })));
    for (const [dz, top, colour, seed] of [[-46, -1, 0x141c42, 5], [-118, 13, 0x27264f, 23]]) {   // two forest ridges: the near one carries the tower
      let k = seed; const rn = () => (k = (k * 16807) % 2147483647, (k - 1) / 2147483646);
      const shape = new THREE.Shape(); shape.moveTo(-520, -190);
      for (let i = 0; i <= 200; i++) { const x = -520 + i * 5.2, base = top + 7 * Math.sin(x * .019 + seed) + 4 * Math.sin(x * .051 + seed * 2); shape.lineTo(x, base - 3 + (i % 2 ? 1.2 + rn() * 3.4 : 0)); }   // every other point is the top of a fir
      shape.lineTo(520, -190);
      const ridge = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: colour, fog: false })); ridge.position.z = dz; hoppFar.add(ridge);
    }
    const stand = new THREE.Group(), hill = new THREE.Group();
    stand.position.set(KOLLEN.x, KOLLEN.y + KOLLEN.rise, KOLLEN.z); stand.scale.setScalar(KOLLEN.scale); stand.rotation.x = KOLLEN.tilt;
    hill.position.set(-KOLLEN.x, -KOLLEN.y, -KOLLEN.z); stand.add(hill); hoppFar.add(stand);
    addJumpHill(hill);
    hoppFar.traverse(o => { o.frustumCulled = false; }); scene.add(hoppFar);
    addKollen(hill);
  }
  hoppFar.visible = true; skyline.visible = false;   // forest hills, the town far below and the tower: not the city from the park
  hoppFar.position.set(camera.position.x * .9, camera.position.y - 27 - (PP.s - .24) * 330, camera.position.z - 330);   // the steeper the hill, the lower the horizon lies
}
/* ---- Fri kjøring: «Julefjellet». A fixed backdrop (the peak with a torchlit zigzag and a star on top, a lit mountain village below)
   and small things beside the run: cabins, signposts, lit arches. Own random stream, only in the plain free run (never race, calendar or themes). ---- */
const freeOnly = () => FREE && !RACE && !PICK && !LV.theme && (LV.id === 'park' || LV.id === 'tirol');
function freeChunk(chunk, index, z0, fairy, fcol, archHouse) {
  let s = (Math.abs(index * 6151 + runSalt * 7) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);   // its own stream: the courses are not touched
  const walls = [], here = z => z <= z0 && z > z0 - CH;
  const piece = (geo, rgb, x, y, z, ry = 0, rz = 0) => { const g = geo.toNonIndexed(); paintRGB(g, rgb[0], rgb[1], rgb[2]); g.deleteAttribute('uv'); xf(g, x, y, z, 0, ry, rz, 1); return g; };
  const lantern = (u, z, y, sc = 3) => { const g = new THREE.Sprite(lampGlowMat); g.position.set(cx(z) + u, y, z); g.scale.setScalar(sc); chunk.group.add(g); };
  const lights = (z, a, b, top, sag, n = 30) => { for (let i = 0; i <= n; i++) { const t = i / n, u = a + (b - a) * t; fairy.push(cx(z) + u, gY(0, z) + top - sag * (1 - (2 * t - 1) ** 2), z); const c = FAIRY[(i + index) % FAIRY.length]; fcol.push(1.8, 1.3 + (i % 3) * .1, .55 + c.b * .2); } };
  // cabins well out from the run, door side to the way, a lantern at the door
  for (const side of [-1, 1]) {
    if (R() < .5) continue;
    const z = z0 - 8 - R() * (CH - 16), u = side * (halfW(z) + 9 + R() * 8), yaw = pathYaw(z) + (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (R() - .5) * .4;
    const base = gY(side * (halfW(z) + 7), z) - .3, av = ARCH && ARCH.tirol && ARCH.tirol[(((index * 3 + (side > 0 ? 1 : 0)) | 0) % ARCH.tirol.length + ARCH.tirol.length) % ARCH.tirol.length];
    if (!av) continue;
    archHouse(av, new THREE.Matrix4().compose(new THREE.Vector3(cx(z) + u, base, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0)), new THREE.Vector3(1, 1, 1)));
    lantern(u - side * 4.4, z + 2, base + 2.2, 4.4);
  }
  // a signpost with two boards now and then, a lantern on top
  if (index % 2 === 0 && !nearHeng(-z0 + 10) && !nearHeng(-z0 + 30)) {
    const side = R() < .5 ? -1 : 1, z = z0 - 12 - R() * 14, u = side * (halfW(z) + 3.1), x = cx(z) + u, y = gY(u, z);
    walls.push(piece(new THREE.BoxGeometry(.16, 2.8, .16), [.2, .13, .08], x, y + 1.3, z));
    walls.push(piece(new THREE.BoxGeometry(1.5, .32, .07), [.62, .2, .12], x - side * .45, y + 2.3, z, pathYaw(z) + .15, .04));
    walls.push(piece(new THREE.BoxGeometry(1.2, .3, .07), [.78, .6, .3], x + side * .35, y + 1.8, z, pathYaw(z) - .25, -.03));
    walls.push(piece(new THREE.BoxGeometry(.3, .08, .3), [.9, .95, 1], x, y + 2.84, z));   // snow on top
    lantern(u, z, y + 3.2, 2.6);
  }
  // a string of lights across the run between two tall posts, every 240 m
  if (index % 6 === 3) {
    const z = z0 - 20, hw = halfW(z) + 2.9;
    for (const sd of [-1, 1]) { const x = cx(z) + sd * hw, y = gY(sd * hw, z); walls.push(piece(new THREE.CylinderGeometry(.1, .14, 8, 6), [.18, .12, .08], x, y + 3.9, z)); lantern(sd * hw, z, y + 8.2, 5); }
    lights(z, -hw, hw, 7.7, 1.8, 34);
  }
  // torches in a short row marking an edge now and then
  if (index % 3 === 1) { const side = index % 2 ? 1 : -1; for (let k = 0; k < 3; k++) { const z = z0 - 8 - k * 7, u = side * (halfW(z) + 2.7); lantern(u, z, gY(u, z) + 1.9, 3.2); walls.push(piece(new THREE.CylinderGeometry(.05, .07, 1.7, 5), [.16, .1, .06], cx(z) + u, gY(u, z) + .8, z)); } }
  if (walls.length) { const m = new THREE.Mesh(merge(walls), vcMat); m.userData.own = true; m.receiveShadow = true; m.castShadow = true; chunk.group.add(m); walls.forEach(g => g.dispose()); }
}
let freeFar = null;
function makeFreeFar() {
  const root = new THREE.Group(), N_ = window.SNOWFX.vnoise;
  const sil = (wide, high, pk, seed, cols, z, jag, step = 120) => {   // a range as a coloured sheet: pointed at pk, snow on top, moon on the left face
    const pos = [], col = [], idx = [], c = new THREE.Color(), ROWS = 6, bot = new THREE.Color(cols[0]), mid = new THREE.Color(cols[1]), top = new THREE.Color(cols[2]);
    const crest = i => { const t = i / step, x = t * 2 - 1, d = Math.abs(x - pk), h = Math.pow(Math.max(0, 1 - d * 1.15), 1.25), j = (N_(t * 17 + seed, 3.1) - .5) * jag + (N_(t * 53 + seed, 8.2) - .5) * jag * .35; return Math.max(.02, h + j * h * .5 + j * .08) * high; };
    for (let i = 0; i <= step; i++) { const cr = crest(i), ct = crest(Math.min(step, i + 1)) - crest(Math.max(0, i - 1)); for (let r = 0; r <= ROWS; r++) {
      const f = r / ROWS, y = cr * f, hf = y / high; pos.push((i / step - .5) * wide, y - 40, z);
      c.copy(bot).lerp(mid, Math.min(1, hf * 2.2)).lerp(top, Math.max(0, Math.min(1, (hf - .34) * 2.4 + (N_(i * .6 + seed, r * .9) - .5) * .9)) * f);
      c.multiplyScalar((ct > 0 ? 1.15 : .72) * (.72 + .5 * N_(i * 1.7 + seed, f * 2.6))); col.push(c.r, c.g, c.b); } }
    for (let i = 0; i < step; i++) for (let r = 0; r < ROWS; r++) { const a = i * (ROWS + 1) + r, b = a + ROWS + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide }));
  };
  root.add(sil(900, 150, -.2, 3, [0x12183a, 0x2a3c70, 0xb8c8f0], -300, 1.05, 200));      // Juletinden
  root.add(sil(1300, 95, .45, 9, [0x10172f, 0x1f2c52, 0x7c92c4], -150, .8, 160));   // the forest ridge in front, darker
  const A = []; const pos = [], col = []; let k = 5; const rn = () => (k = (k * 16807) % 2147483647, (k - 1) / 2147483646);
  const peakX = -.2 * 450, peakY = 150 * .98 - 40;
  { const legs = 7, hpk = 150; let n = 0; for (let L = 0; L < legs; L++) { const hf0 = .08 + L * .1, hf1 = hf0 + .09, w = hf => (1 - Math.pow(hf, .8)) * 450 / 1.15 * .5; for (let i = 0; i < 26; i++) { const q = i / 25, hf = hf0 + (hf1 - hf0) * q, ww = w(hf), x = peakX + (L % 2 ? 1 - 2 * q : 2 * q - 1) * ww * (1 - L * .05), y = hf * hpk * .93 - 40 + 3; pos.push(x, y, -296); const v = .8 + rn() * .5; col.push(1.9 * v, .95 * v, .32 * v); n++; } } }   // the torch procession switchbacking up the peak
  for (let i = 0; i < 260; i++) { const x = -330 - rn() * 150 + (rn() - .5) * 60, y = -34 + rn() * 17, w = .6 + rn() * .6; pos.push(x, y, -148 + rn() * 8); const warm = rn() < .8; col.push(warm ? 1.8 * w : .6, warm ? 1.2 * w : .9, warm ? .5 * w : 1.5 * w); }   // a lit mountain village on the forest ridge
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  root.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 2.3, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, fog: false })));
  for (const [x, y, z, sc, c] of [[peakX, peakY + 4, -296, 70, 0xffe9b0], [peakX, peakY + 4, -296, 22, 0xffffff], [-380, -22, -146, 90, 0xff9a40]]) {   // the star on the summit and the glow over the village
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: c, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true, opacity: .85 })); sp.position.set(x, y, z); sp.scale.set(sc, sc, 1); root.add(sp);
  }
  root.traverse(o => { o.frustumCulled = false; }); scene.add(root); return root;
}
function updateFreeFar() {
  if (!freeOnly()) { if (freeFar) freeFar.visible = false; return; }
  freeFar = freeFar || makeFreeFar(); freeFar.visible = true; skyline.visible = cityGlow.visible = mtnGroup.visible = false;
  freeFar.position.set(camera.position.x * .9, camera.position.y - 150, camera.position.z - 120);
}
/* ---- Fløyen: the funicular and the viewing decks at the top, walls and a stone bridge in the forest, wooden houses,
   and a little Christmas market by the wharf gables at the bottom ---- */
/* FJELL and FLOY (models/fjell.js, models/floyen.js) are declared and filled in by loadBaseModels() in 41-lofoten.js */
const flWinMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color().setRGB(2.5, 2.1, 1.55) });
/* ---- traffic on the mountain road (Trollstigen): cars, buses, a campervan, vans and snow ploughs, made from the
   car models in tools/blender/biler.py. Oncoming ones keep to your left and come up the hill with their lights on; slow ones
   drive down ahead of you in your right lane, and you can sit in their wind. The ploughs clear the road behind them, so the
   snow is deep before a plough and thin after it (tsDepth). Nothing here changes the other courses. ---- */
/* models/biler.js (1.4 MB: cars, buses, ploughs + BILER_META) is only used on this course, but it is still fetched with all the other packs
   (loadAllPacks in 72-ui-input) so that everybody starts from the same world. Without the pack (load failed) the course runs without traffic. */
let BILER = null, bilerTried = false, bilerAsked = null;
function loadBiler() {
  if (bilerTried) return Promise.resolve();
  return bilerAsked || (bilerAsked = loadScript('models/biler.js').then(() => {
    if (window.BILER_PACK) BILER = new Proxy({}, { get: (c, k) => c[k] || (window.BILER_PACK[k] ? (c[k] = packedGeo(window.BILER_PACK[k])) : null) });
  }).catch(e => { console.warn('[biler] the traffic models would not load, Trollstigen runs without traffic', e); }).then(() => { bilerTried = true; }));
}
const TRAFFIC = { first: 215, gap: [100, 170], lead: 150, leadDown: 75, lane: 4.5 };
const tlMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(3, .18, .12), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
const traffic = [], tfPool = {}; let tfPlan = [], tfNext = 0;
const TF_KINDS = ['bil1', 'bil2', 'bil3', 'bobil1', 'varebil', 'buss1', 'buss2', 'lastebil'];
function tfFree(d0, d1, at) {   // a stretch where traffic may drive: not by a jump, the bridge, a piste basher, Santa or the finish, and wide enough
  for (let d = d0; d <= d1; d += 8) {
    if (tsNearBridge(d, 42) || tsGroomZone(d) || d > RACE_LEN - 140 || d < 120 || halfW(-d) < 6.2 || (Math.abs(d - at) < 24 && nearHeng(d)) || Math.abs(d - (CFG.santaAt || -999)) < 55) return false;
    if (TS_JUMPS.some(j => d > j.d - 28 && d < j.d + 75 + (j.big ? 18 : 0))) return false;
  }
  return true;
}
function trafficReset() {
  traffic.splice(0).forEach(v => { v.it.used = false; v.it.g.visible = false; }); tfPlan = []; tfNext = 0;
  if (!BILER || LV.id !== 'trollstigen') return;
  for (const at of TS_PLOWS) if (tfFree(at - 60, at + 10, at)) tfPlan.push({ at, name: 'plog', dir: 1, v: 6.4, u: -3.7, plow: true });
  let d = TRAFFIC.first, k = 0;
  while (d < RACE_LEN - 300) {
    const h = tsHash(d, 3.3 + k), h2 = tsHash(k, d * .3), dir = h < .5 ? 1 : -1, name = TF_KINDS[Math.floor(h2 * TF_KINDS.length) % TF_KINDS.length];
    if (!TS_PLOWS.some(p => Math.abs(p - d) < 70) && tfFree(dir > 0 ? d - 60 : d - 10, dir > 0 ? d + 10 : d + 70, d)) {
      tfPlan.push({ at: d, name, dir, v: dir > 0 ? 9 + h2 * 4 : 11 + h * 3, u: dir > 0 ? -TRAFFIC.lane : TRAFFIC.lane });
      d += rand0(h2, TRAFFIC.gap[0], TRAFFIC.gap[1]);
    } else d += 30;
    k++;
  }
  tfPlan.sort((a, b) => a.at - b.at);
}
const rand0 = (t, a, b) => a + (b - a) * t;
function tfItem(name) {
  const pool = tfPool[name] || (tfPool[name] = []), free = pool.find(x => !x.used); if (free) return free;
  if (pool.length >= 2 || !BILER[name]) return null;
  const meta = window.BILER_META[name], g = new THREE.Group(), m = new THREE.Mesh(BILER[name], vcMat); m.castShadow = m.receiveShadow = true; g.add(m);
  if (BILER[name + 'Win']) g.add(new THREE.Mesh(BILER[name + 'Win'], flWinMat));
  const heads = [], tails = [];
  for (const p of meta.hl) if (p) { const sp = new THREE.Sprite(headMat); sp.position.set(p[0], p[1], p[2] + .1); sp.scale.setScalar(.9); g.add(sp); heads.push(sp); }
  for (const p of meta.tl) if (p) { const sp = new THREE.Sprite(tlMat); sp.position.set(p[0], p[1], p[2] - .1); sp.scale.setScalar(.7); g.add(sp); tails.push(sp); }
  let bc = null; if (meta.beacon) { bc = new THREE.Sprite(plowGlowMat); bc.position.set(...meta.beacon); bc.scale.setScalar(1.7); g.add(bc); }
  const beam = new THREE.Mesh(beamGeo, beamMat); beam.position.set(0, .08, meta.len / 2 - 1); g.add(beam);
  g.visible = false; scene.add(g); const it = { g, used: false, heads, tails, bc, beam, meta }; pool.push(it); return it;
}
function tfSpot(e, z) {   // keep clear of rocks and snowmen in the lane it will drive in
  const meta = window.BILER_META[e.name], hw = meta.wid / 2 + .5, d0 = -z, a = e.dir > 0 ? d0 - 60 : d0 - 8, b = e.dir > 0 ? d0 + 8 : d0 + 70;
  for (const du of [0, e.u > 0 ? -1.1 : 1.1, e.u > 0 ? 1.0 : -1.0]) {
    let ok = true; const u = e.u + du;
    for (const c of chunks) { for (const o of c.colliders) if (-o.z > a && -o.z < b && Math.abs(u - o.u) < (o.w || o.r) + hw) { ok = false; break; } if (!ok) break; }
    if (ok) return u;
  }
  return null;
}
function updateTraffic(dt) {
  if (!tsMode() || state !== 'play' || !RACE || RC.count > 0 || RC.done) { if (state === 'title') return; }
  if (tsMode() && state === 'play' && RACE && RC.count <= 0 && !RC.done) {
    while (tfNext < tfPlan.length) {
      const e = tfPlan[tfNext];
      if (e.at < -P.z + 30) { tfNext++; continue; }
      if (-P.z + (e.dir < 0 ? TRAFFIC.leadDown : TRAFFIC.lead) < e.at) break;
      tfNext++;
      const u = tfSpot(e, -e.at), it = u === null ? null : tfItem(e.name); if (!it) continue;
      it.used = true; it.g.visible = true; const meta = it.meta;
      for (const s of it.heads) s.visible = e.dir > 0; for (const s of it.tails) s.visible = e.dir < 0; it.beam.visible = e.dir > 0;
      traffic.push({ it, u, z: -e.at, v: e.v, dir: e.dir, plow: !!e.plow, hl: meta.len / 2, hw: meta.wid / 2, hgt: meta.hgt, t: rand(0, 6), np: false, hit: false });
    }
  }
  for (let i = traffic.length - 1; i >= 0; i--) {
    const v = traffic[i]; v.t += dt; v.z += v.dir * v.v * dt;
    markSeen(v);
    if (v.plow && v.it.bc) v.it.bc.visible = Math.sin(v.t * 9) > -.2;
    if (v.plow && Math.random() < dt * 40) { wpos(v.u + rand(-1.6, 1.6), v.z + v.hl + .6, .5, _a); fx.emit(_a.x, _a.y, _a.z, rand(-3, 3), rand(1, 3.5), rand(1, 4), .6, rand(.3, .5), .85); }
    else if (Math.random() < dt * 14) { wpos(v.u + rand(-.9, .9), v.z - v.dir * v.hl, .3, _a); fx.emit(_a.x, _a.y, _a.z, rand(-1, 1), rand(.5, 1.5), -v.dir * rand(1, 3), .5, rand(.2, .35), .7); }
    placeOnPath(v.it.g, v.u, v.z, Math.sin(v.t * 11 + i) * .012, v.dir < 0 ? Math.PI : 0, v.dir < 0 ? -2 * pathPitch(v.z) : 0);   // turned round, the slope has to tip the other way
    if (v.z > P.z + 30 || v.z < P.z - 300 || -v.z > RACE_LEN - 60) { v.it.used = false; v.it.g.visible = false; traffic.splice(i, 1); }
  }
}
function trafficHit() {
  for (const v of traffic) {
    const dz = v.z - P.z, du = Math.abs(v.u - P.lat);
    if (!v.hit && P.inv <= 0 && dz > -(v.hl + PHYS.playerHalfL * PHYS.hit) && dz < v.hl + .3 && du < v.hw + PHYS.playerHalfW * PHYS.hit && P.h < v.hgt - .3) {
      v.hit = v.np = true; crashPlayer({ u: v.u, seenT: v.seenT }, v.plow ? 'brøytebil' : 'bil'); return;
    }
    if (!v.np && dz > v.hl + 1 && dz < v.hl + 5) { v.np = true; if (!v.hit && P.inv <= 0 && du < v.hw + 1.9) nearMiss(v.dir > 0 ? 'RETT FORBI!' : 'NÆRE PÅ!', v.dir > 0 ? 110 : 80); }
  }
}
const flStreamMat = new THREE.MeshStandardMaterial({ color: 0x1c4462, roughness: .1, metalness: .65, side: THREE.DoubleSide });
const flStreetMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .8 });   // house fronts catch the light from windows and lanterns
flStreetMat.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * vec3(.34, .25, .16);'); };
function floyenChunk(chunk, index, z0, parts, fairy, fcol, archHouse) {
  if (!FLOY) return;
  let s = (Math.abs(index * 5281 + runSalt * 13) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);   // its own stream: the course is not touched
  const street = [], windows = [], walls = [], ramps = [];
  const here = z => z <= z0 && z > z0 - CH;
  const put = (name, u, z, ry, y, sc = 1, into = street, pitch = 0) => {
    const g = FLOY[name]; if (!g) return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(cx(z) + u, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, ry, 0, 'YXZ')), new THREE.Vector3(sc, sc, sc));
    into.push(g.clone().applyMatrix4(M));
    const w = FLOY[name + 'Win']; if (w) windows.push(w.clone().applyMatrix4(M));
  };
  // a facade house if they are loaded, otherwise my simple one in the same spot
  const house = (id, simple, u, z, ry, y, sc = 1) => {
    const v = BERG && BERG[id]; if (!v) { put(simple, u, z, ry, y, sc * 1.1); return; }
    archHouse(v, new THREE.Matrix4().compose(new THREE.Vector3(cx(z) + u, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(sc, sc, sc)));
  };
  const along = (name, u, z, lift = 0) => put(name, u, z, pathYaw(z), gY(u, z) + lift, 1, walls, pathPitch(z));
  const lantern = (u, z, y, sc = 2.2) => { const g = new THREE.Sprite(lampGlowMat); g.position.set(cx(z) + u, y, z); g.scale.setScalar(sc); chunk.group.add(g); };
  const lights = (z, a, b, top, sag, n = 34) => {   // a string of lights across the way
    for (let i = 0; i <= n; i++) { const t = i / n, u = a + (b - a) * t, y = gY(0, z) + top - sag * (1 - (2 * t - 1) ** 2); fairy.push(cx(z) + u, y, z); const c = FAIRY[i % 2 ? 1 : 0]; fcol.push(1.9, 1.35 + (i % 3) * .08, .55 + c.b * .1); }
  };
  // two humps of snow to jump from
  for (const j of FL_JUMPS) {
    const zc = -(j.d - j.L / 2); if (!here(zc)) continue;
    const u = freeLine(zc);
    chunk.ramps.push({ z: zc, u, w: 7.4, L: j.L, H: j.H, soft: true });
    ramps.push(hoppRampGeo(u, zc, 7.4, j.L, j.H, true));
    for (const sd of [-1, 1]) { const f = flagProto.clone(), fu = u + sd * 5.9; xf(f, cx(zc) + fu, gY(fu, zc), zc, 0, 0, 0, 1.3); parts.push(f); }
  }
  for (let k = 0; k < 10; k++) {
    const z = z0 - 2 - k * 4, d = -z, id = flPart(d).id, hw = halfW(z);
    // dry-stone walls along the forest road; at the viewpoints a low one guards the drop
    for (const side of [-1, 1]) {
      const open_ = side < 0 && flOpen(d) > .45, stone = id === 'f_stein' || id === 'f_sving' || open_ || (id === 'f_eventyr' && k % 3 !== 0);
      if (!stone || Math.abs(d - FL_BRIDGE) < 10 || d > 1196 || d < 6) continue;
      along((k + side) % 2 ? 'wallA' : 'wallB', side * (hw + 1.5), z, -.1);
    }
    // the funicular, running beside the way from the top
    if (d > 8 && d < 424) along('rails', hw + 6.4, z, .04);
  }
  if (here(-44)) { const z = -44, u = halfW(z) + 12.6; put('station', u, z, pathYaw(z) - Math.PI / 2, gY(u - 3, z) - .15, 1.12); lantern(u - 4.6, z, gY(u - 4, z) + 2.4, 6); }
  for (const d of [24, 214, 262, 876]) {   // viewing decks out over the drop
    if (!here(-d)) continue; const z = -d, u = -(halfW(z) + 3.9);
    put('deck', u, z, pathYaw(z), gY(u + 1.6, z) - .12); lantern(u + 1.7, z - 3, gY(u + 1.6, z) + 2.7);
    along('bench', -(halfW(z) + 2.9), z + 1.8, .1);
    for (const dz of [-1.2, .6]) { const g = HOPP && HOPP.fans; if (g && d === 24 && dz < 0) { const m = g.clone(); xf(m, cx(z + 5) - halfW(z) - 3.6, gY(-halfW(z) - 3, z + 5) - .05, z + 5, 0, pathYaw(z) + Math.PI / 2, 0, .8); street.push(m); } }
  }
  // benches here and there along the forest road
  if (index % 3 === 1) { const z = z0 - 17, d = -z, side = index % 2 ? 1 : -1; if (d > 420 && d < 1180 && Math.abs(d - FL_BRIDGE) > 16) put('bench', side * (halfW(z) + 2.7), z, pathYaw(z) + (side > 0 ? Math.PI : 0), gY(side * (halfW(z) + 2.5), z), 1.15, walls); }
  // mid-course: Bergen villas on the slope, a halt on the funicular, lit poles along its rails, trail signs. A second stream of its own: the town below keeps its layout
  {
    let q = (Math.abs(index * 3571 + runSalt * 11) % 2147483646) + 1; const Q = () => (q = (q * 16807) % 2147483647, (q - 1) / 2147483646);
    const pc = (geo, rgb, x, y, z, ry = 0, rz = 0) => { const g = geo.toNonIndexed(); paintRGB(g, rgb[0], rgb[1], rgb[2]); g.deleteAttribute('uv'); xf(g, x, y, z, 0, ry, rz, 1); return g; };
    for (let k = 0; k < 4; k++) {
      const z = z0 - 5 - k * 10, d = -z; if (d < 440 || d > 1190 || Math.abs(d - FL_BRIDGE) < 34 || flChute(d) > .08) continue;
      const gran = flPart(d).id === 'f_gran' || flPart(d).id === 'f_hus', every = gran ? 3 : 5;
      for (const side of [-1, 1]) {
        if (side < 0 && flOpen(d) > .3) continue;                                 // nothing hangs over the drop
        if (((index * 4 + k + (side > 0 ? 2 : 0)) % every + every) % every !== 0) continue;
        const hw = halfW(z), pick = (index * 3 + k + (side > 0 ? 1 : 0)) % 4, u = side * (hw + 8.5 + Q() * 4.5);
        house('hus' + pick, ['husRed', 'husOchre', 'husWhite', 'husBlue'][pick], u, z + (Q() - .5) * 3, pathYaw(z) - side * Math.PI / 2 + (Q() - .5) * .4, gY(side * (hw + 6), z) - .2, .9 + Q() * .12);
        lantern(u - side * 4.2, z + 2, gY(side * (hw + 6), z) + 2.1, 4.2);
        if (Q() < .6) along((k + side) % 2 ? 'wallA' : 'wallB', side * (hw + 2.4), z - 3, -.1);   // a garden wall in front of it
      }
    }
    if (here(-412)) { const z = -412, u = halfW(z) + 12.6; put('station', u, z, pathYaw(z) - Math.PI / 2, gY(u - 3, z) - .15, 1.05); lantern(u - 4.6, z, gY(u - 4, z) + 2.4, 5.5); }   // the halt halfway down the funicular
    { const z = z0 - 20, d = -z; if (d > 36 && d < 436) {   // poles beside the rails with a string of lights from one to the next
        const u = halfW(z) + 8.4, x = cx(z) + u, y = gY(u, z);
        walls.push(pc(new THREE.CylinderGeometry(.07, .1, 6.8, 6), [.2, .13, .09], x, y + 3.2, z));
        walls.push(pc(new THREE.BoxGeometry(1.7, .1, .1), [.2, .13, .09], x, y + 6.3, z, pathYaw(z)));
        lantern(u, z, y + 6.9, 3.2);
        for (let i = 1; i < 12; i++) { const t = i / 12, zz = z - 40 * t, uu = halfW(zz) + 8.4; fairy.push(cx(zz) + uu, gY(uu, zz) + 6.6 - 1.1 * Math.sin(Math.PI * t), zz); fcol.push(1.9, 1.35, .55); }
    } }
    if (index % 3 === 0) { const z = z0 - 14 - Q() * 10, d = -z; if (d > 90 && d < 1190 && flChute(d) < .08 && Math.abs(d - FL_BRIDGE) > 20) {   // a trail sign with two boards
        const side = Q() < .5 ? -1 : 1, u = side * (halfW(z) + 3.2), x = cx(z) + u, y = gY(u, z);
        walls.push(pc(new THREE.BoxGeometry(.16, 2.7, .16), [.2, .13, .08], x, y + 1.3, z));
        walls.push(pc(new THREE.BoxGeometry(1.5, .32, .07), [.62, .2, .12], x - side * .45, y + 2.25, z, pathYaw(z) + .15, .04));
        walls.push(pc(new THREE.BoxGeometry(1.2, .3, .07), [.85, .78, .6], x + side * .35, y + 1.75, z, pathYaw(z) - .25, -.03));
        walls.push(pc(new THREE.BoxGeometry(.3, .08, .3), [.9, .95, 1], x, y + 2.74, z)); lantern(u, z, y + 3.1, 2.4);
    } }
  }
  // the stone bridge and the half-frozen stream under it
  const zb = -FL_BRIDGE;
  if (here(zb)) {
    for (const side of [-1, 1]) {
      const u = side * (halfW(zb) + .75);
      put('bridgeSide', u, zb, pathYaw(zb) + (side < 0 ? Math.PI : 0), cy(zb), 1, walls, pathPitch(zb) * (side < 0 ? -1 : 1));
      for (const dz of [-7, 7]) lantern(u, zb + dz, cy(zb + dz) + 1.9);
      const pos = [], idx = [], N = 12;
      for (let i = 0; i <= N; i++) { const x = side * (halfW(zb) + .2 + i * 3), wob = Math.sin(i * .9) * 1.2; for (const dz of [-3.4, 3.4]) pos.push(cx(zb) + x, cy(zb + dz * .35) - 2.7 - i * .09, zb + dz + wob); }
      for (let i = 0; i < N; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, flStreamMat); m.userData.own = true; m.receiveShadow = true; chunk.group.add(m);
    }
  }
  // the enchanted forest: strings of lights between the firs
  for (const dz of [8, 28]) { const z = z0 - dz, d = -z; if (flPart(d).id === 'f_eventyr' && !nearJump(d, 20, 50)) lights(z, -halfW(z) - 2, halfW(z) + 2, 7.4, 1.5); }
  // the way into town: wooden houses a few at a time, with gardens and gaps between them
  for (let k = 0; k < 4; k++) {
    const z = z0 - 5 - k * 10, d = -z; if (d < 1212 || d >= 1400) continue;
    for (const side of [-1, 1]) {
      const pick = (((index * 4 + k) * 2 + (side > 0 ? 3 : 0)) % 7 + 7) % 7;
      if (pick < 4) {
        const u = side * (halfW(z) + 6.2 + R() * 3.4);
        house(['hus1', 'hus2', 'hus0', 'hus3'][pick], ['husRed', 'husOchre', 'husWhite', 'husBlue'][pick], u + side * 1.2, z + (R() - .5) * 3, pathYaw(z) - side * Math.PI / 2 + (R() - .5) * .5, gY(side * (halfW(z) + 3), z) - .15, .9 + R() * .1);
      } else along((k + side) % 2 ? 'wallA' : 'wallB', side * (halfW(z) + 2.4), z, -.1);   // a garden wall where there is no house
      if (pick === 5) house('hus0', 'husGreen', side * (halfW(z) + 18 + R() * 5), z - 3, pathYaw(z) - side * Math.PI / 2 + (R() - .5) * .7, gY(side * (halfW(z) + 16), z - 3) - .4, .95);
    }
  }
  for (const dz of [10, 30]) { const z = z0 - dz, d = -z; if (d > 1214 && d < 1700 && Math.abs(d - 1600) > 8) lights(z, -halfW(z) - 2.6, halfW(z) + 3.4, 7.2, 1.4); }
  // Julemarkedet: the row of tall wharf gables on one side, with the market in front of it ...
  for (let k = 0; k < 8; k++) {
    const z = z0 - 2.5 - k * 5, d = -z; if (d < 1428 || d > 1712) continue;
    const n = index * 8 + k, kind = ['bryggeOchre', 'bryggeRed', 'bryggeWhite', 'bryggeBrown', 'bryggeRed', 'bryggeOchre', 'bryggeWhite'][((n % 7) + 7) % 7];
    house({ bryggeRed: 'brygge0', bryggeOchre: 'brygge1', bryggeWhite: 'brygge2', bryggeBrown: 'brygge3' }[kind], kind, halfW(z) + 10.6, z, pathYaw(z) - Math.PI / 2, gY(halfW(z) + 5, z) - .2, .96 + (((n % 3) + 3) % 3) * .045);
    if (((n % 4) + 4) % 4 === 1) { const su = halfW(z) + 3.2; put(n % 8 < 4 ? 'stallRed' : 'stallGreen', su, z, pathYaw(z) - Math.PI / 2, gY(su, z) - .06); lantern(halfW(z) + 2.4, z, gY(su, z) + 2.1, 3.2); }
    else if (((n % 4) + 4) % 4 === 3 && HOPP && HOPP.fans) { const fu = halfW(z) + 3, g = HOPP.fans.clone(); xf(g, cx(z) + fu, gY(fu, z) - .08, z, 0, pathYaw(z) - Math.PI / 2, 0, .92); street.push(g); }
  }
  // ... and the harbour on the other: a quay with lanterns, dark water, boats and the lights on the far side
  if (-(z0 - CH) > 1400 && -z0 < 1760) {
    const pos = [], idx = [], N = 10;
    for (let i = 0; i <= N; i++) { const z = Math.min(z0 - CH * i / N, -1414); for (const du of [5.5, 11, 22, 40, 66]) pos.push(cx(z) - halfW(z) - du, cy(z) - 1.35, z); }
    for (let i = 0; i < N; i++) for (let c = 0; c < 4; c++) { const a = i * 5 + c, b = a + 1, d = a + 5, e = d + 1; idx.push(a, d, b, b, d, e); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    const water = new THREE.Mesh(g, flStreamMat); water.userData.own = true; water.receiveShadow = true; chunk.group.add(water);
  }
  for (let k = 0; k < 8; k++) {
    const z = z0 - 2.5 - k * 5, d = -z; if (d < 1424 || d > 1730) continue;
    const edge = -(halfW(z) + 5.2), n = index * 8 + k;
    const bollard = new THREE.CylinderGeometry(.17, .22, .7, 7).toNonIndexed(); paintRGB(bollard, .05, .05, .06); bollard.deleteAttribute('uv'); xf(bollard, cx(z) + edge + .35, gY(edge + .35, z) + .3, z, 0, 0, 0, 1); walls.push(bollard);
    if (((n % 3) + 3) % 3 === 0) {   // a lantern on the quay, with its light lying on the water
      const y = gY(edge + .5, z); const pole = new THREE.CylinderGeometry(.06, .08, 2.9, 6).toNonIndexed(); paintRGB(pole, .04, .045, .055); pole.deleteAttribute('uv'); xf(pole, cx(z) + edge + .5, y + 1.4, z, 0, 0, 0, 1); walls.push(pole);
      lantern(edge + .5, z, y + 2.95, 2.6);
      for (let m = 0; m < 5; m++) { fairy.push(cx(z) + edge - 2.2 - m * 1.5 - R(), cy(z) - 1.28, z + (R() - .5) * 1.4); fcol.push(1.7 - m * .24, 1.15 - m * .17, .5 - m * .07); }
    }
    const boat = LOF && LOF.boat;
    if (boat && ((n % 4) + 4) % 4 === 2) { const g = boat.clone(); xf(g, cx(z) + edge - 5.5 - R() * 9, cy(z) - 1.2, z, 0, pathYaw(z) + (R() - .5) * .7, 0, 1.15 + R() * .35); walls.push(g); if (LOF.boatWin) { const w = LOF.boatWin.clone(); xf(w, cx(z) + edge - 8, cy(z) - 1.2, z, 0, pathYaw(z), 0, 1.15); windows.push(w); } }
    if (((n % 11) + 11) % 11 === 5) {   // a tall ship at the quay, her masts strung with lights
      const x = edge - 8;
      const hull = new THREE.BoxGeometry(3.4, 1.5, 11).toNonIndexed(); paintRGB(hull, .035, .04, .06); hull.deleteAttribute('uv'); xf(hull, cx(z) + x, cy(z) - .8, z, 0, pathYaw(z), 0, 1); walls.push(hull);
      for (const [dz, H] of [[-3.4, 9], [0, 12], [3.4, 8.5]]) {
        const mast = new THREE.CylinderGeometry(.07, .11, H, 5).toNonIndexed(); paintRGB(mast, .2, .14, .09); mast.deleteAttribute('uv'); xf(mast, cx(z + dz) + x, cy(z) - .2 + H / 2, z + dz, 0, 0, 0, 1); walls.push(mast);
        for (let m = 0; m <= 12; m++) { const t = m / 12; for (const sd of [-1, 1]) { fairy.push(cx(z + dz) + x + sd * 2.1 * (1 - t), cy(z) + .4 + (H - .8) * t, z + dz); fcol.push(1.9, 1.5, .75); } }
      }
    }
    if (((n % 2) + 2) % 2 === 0) {   // houses with lit windows across the water
      const u = -(halfW(z) + 48 + R() * 12);
      const k2 = (R() * 4) | 0; house('hus' + k2, ['husWhite', 'husRed', 'husOchre', 'husBlue'][k2], u, z, pathYaw(z) + Math.PI / 2 + (R() - .5) * .3, cy(z) - .9 + R() * .7, .74 + R() * .14);
    }
  }
  for (const [d, u, sc] of [[1504, 1, 1.05], [1664, 0, 1.3]]) if (here(-d)) {   // the great Christmas trees: one beside the way, one waiting beyond the finish
    const z = -d, x = u ? u * (halfW(z) + 4.2) : 0; put('xmas', x, z, 0, gY(x, z) - .2, sc);
    lantern(x, z, gY(x, z) + 6 * sc, 12);
  }
  if (RACE && index === RACE_LEN / CH && HOPP && HOPP.portal) { const g = HOPP.portal.clone(), z = -RACE_LEN; xf(g, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); street.push(g); if (HOPP.portalWin) { const w = HOPP.portalWin.clone(); xf(w, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); windows.push(w); } }
  const mesh = (list, mat, shadow) => { if (!list.length) return; const m = new THREE.Mesh(merge(list), mat); m.userData.own = true; m.receiveShadow = true; m.castShadow = !!shadow; chunk.group.add(m); list.forEach(g => g.dispose()); };
  flGuides(chunk, z0, walls, windows);
  mesh(street, flStreetMat); mesh(walls, vcMat); mesh(ramps, hoppSideMat); mesh(windows, flWinMat);
}
/* Bergen's houses with the same facade material as the park houses (winter edition):
   models/houses_bergen.js from tools/arch/bake-bergen.mjs. Loaded the first time this course is ridden. */
let BERG = null, bergAsked = null;
function loadBergen() {
  return bergAsked || (bergAsked = loadArch().then(() => {   // the Bergen houses share ARCH's facade material, so ARCH must exist first
    if (!ARCH) return;
    return loadScript('models/houses_bergen.js').then(() => {
      const keep = window.HOUSES_PACK; window.HOUSES_PACK = window.BERGEN_PACK;
      try { BERG = window.SNOWFX_ARCH.create(THREE, renderer).houses; } finally { window.HOUSES_PACK = keep; }
    });
  }).catch(e => { bergAsked = null; console.warn('[floyen] using the simple houses', e); }));
}
/* the view from Fløyen: a calm backdrop of ridges and mountains with a few lights far off. It comes closer the further down you get */
const FL_VIEW = { up: .13, lo: -.42, hi: -.12, z0: 300, z1: 215, tilt: .015 };   // the town sits a little above where you are looking, between these angles below your eyes
const _flDir = new THREE.Vector3(); let flAngle = null;
let flFar = null, flCar = null, flCarD = 40;
/* ---- Trollstigen: what stands along the run. Cliff and falls are built here; walls, bridge and houses are borrowed
   from the Bergen pack ---- */
const tsRockMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .95, flatShading: false, side: THREE.DoubleSide });   // the rock pieces are single shells: draw both sides so nothing is hollow or see-through
tsRockMat.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += diffuseColor.rgb * vec3(.34, .46, .66);'); };   // the blue light off the snow, so that the shaded rock never goes black
const tsRoadMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .88, side: THREE.DoubleSide });
const tsIceMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .18, metalness: .15, emissive: 0x1b4a66, emissiveIntensity: .6, transparent: true, opacity: .93 });
const tsFallMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uT: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
  fragmentShader: `uniform float uT; varying vec2 vUv;
    float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h(i), h(i + vec2(1., 0.)), f.x), mix(h(i + vec2(0., 1.)), h(i + 1.), f.x), f.y); }
    void main() {
      float run = n(vec2(vUv.x * 22., vUv.y * 5. + uT * 2.4)) * .65 + n(vec2(vUv.x * 51., vUv.y * 13. + uT * 3.7)) * .35;
      float frozen = smoothstep(.46, .68, n(vec2(vUv.x * 7., vUv.y * 3.)));
      float edge = smoothstep(0., .2 + .12 * n(vec2(vUv.y * 17., 3.)), vUv.x) * smoothstep(1., .8 - .12 * n(vec2(vUv.y * 13., 9.)), vUv.x);
      vec3 col = mix(vec3(.30, .55, .68), vec3(.86, .95, 1.), mix(smoothstep(.35, .8, run), .75, frozen));
      gl_FragColor = vec4(col, edge * mix(.55 + .4 * run, .92, frozen));
      #include <colorspace_fragment>
    }` });
const TS_PLOWS = [470, 1250, 1990, 2650];   // where the snow ploughs meet you; the road behind each is cleared (further down the course)
function tsDepth(d) {   // 0 = ploughed thin, 1 = deep untouched snow
  let k = .45 + .55 * zss(.3, .7, window.SNOWFX.vnoise(d * .0075, 7.3));
  for (const a of TS_PLOWS) k *= 1 - zss(a - 12, a + 22, d) * (1 - zss(a + 250, a + 360, d)) * .92;
  return k;
}
const tsHash = (a, b) => { const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return v - Math.floor(v); };
// the cliff's profile: [how far out from its foot, how high]. Where it goes more out than up there is a ledge with snow on it
const TS_FACE = [[0, -.4], [.25, 3], [.75, 3.2], [1.1, 7.4], [1.7, 7.65], [2.2, 12.4], [2.9, 12.65], [3.8, 17], [6.5, 17.4], [10, 12]];
const TS_ROWS = 18;
// a point on the cliff: t is 0 at the foot and 1 behind the top. Smooth noise gives it ribs, clefts and ledges that hang together
function tsCliffPoint(z, side, t, amp, out) {
  const N = window.SNOWFX.vnoise, n = TS_FACE.length - 1, k = Math.min(n - 1, Math.floor(t * n)), f = t * n - k, o = lerp(TS_FACE[k][0], TS_FACE[k + 1][0], f), h = lerp(TS_FACE[k][1], TS_FACE[k + 1][1], f);
  // ribs of rock stick out now and then: their uphill faces are turned to you, so the cliff reads as a cliff from the track
  const run = -z / 15 + side * .37 + (N(t * 3.1, side * 7) - .5) * .35, g = run - Math.floor(run), rib = Math.pow(g < .75 ? g / .75 : (1 - g) / .25, 1.4) * (1.6 + N(Math.floor(run) * 3.7, side) * 2.4);
  const grip = Math.min(1, t * 7), rough = (N(-z * .21 + side * 31, t * 8.5) - .5) * 2.1 + (N(-z * .58, t * 21 + side * 5) - .5) * .8;
  const u = side * (halfW(z) + 2.2 + o + 2.4 - rib * (t > .85 ? .35 : 1) * .8 + rough * grip * .8);
  const deep = 17.5 * (1 - zss(15, 24, Math.abs(-z - TS_BRIDGE)));   // at the bridge the rock goes right down into the gorge
  const y = gY(side * (halfW(z) - .2), z) - .5 + (h + (N(-z * .16 + 11, t * 6 + side) - .5) * 2.4 * grip) * amp - deep * Math.max(0, 1 - t * 4);
  return out.set(cx(z) + u, y, z);
}
function tsChunk(chunk, index, z0, fairy, fcol) {
  const walls = [], windows = [], ramps = [], ice = [];
  const rock = { dark: new THREE.Color(0x39414d), mid: new THREE.Color(0x4e5865), light: new THREE.Color(0x747b82), snow: new THREE.Color(0xd4e2ee) };
  const here = z => z <= z0 && z > z0 - CH;
  const put = (name, u, z, ry, y, sc = 1, into = walls, pitch = 0) => {
    const g = FLOY && FLOY[name]; if (!g) return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(cx(z) + u, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, ry, 0, 'YXZ')), new THREE.Vector3(sc, sc, sc));
    into.push(g.clone().applyMatrix4(M)); const w = FLOY[name + 'Win']; if (w) windows.push(w.clone().applyMatrix4(M));
  };
  const along = (name, u, z, lift = 0) => put(name, u, z, pathYaw(z), gY(u, z) + lift, 1, walls, pathPitch(z));
  const paintBox = (w, h, d, rgb) => { const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); paintRGB(g, rgb[0], rgb[1], rgb[2]); g.deleteAttribute('uv'); return g; };
  const lantern = (u, z, y, sc = 2.2) => { const g = new THREE.Sprite(lampGlowMat); g.position.set(cx(z) + u, y, z); g.scale.setScalar(sc); chunk.group.add(g); };
  const piece = (geo, rgb, x, y, z, ry = 0) => { const g = geo.toNonIndexed(); paintRGB(g, rgb[0], rgb[1], rgb[2]); g.deleteAttribute('uv'); xf(g, x, y, z, 0, ry, 0, 1); return g; };
  // ---- the mountain side
  const pos = [], col = [], a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e = new THREE.Vector3(), tint = new THREE.Color();
  const face = (p, q, r, colour, v) => { for (const w of [p, q, r]) pos.push(w.x, w.y, w.z); tint.copy(colour).multiplyScalar(v); for (let i = 0; i < 3; i++) col.push(tint.r, tint.g, tint.b); };
  if (FJELL) {
    const rockParts = [], sh = new THREE.Matrix4(), place = new THREE.Matrix4(), mq = new THREE.Quaternion(), ms = new THREE.Vector3(), mp = new THREE.Vector3();
    const wallAt = (d, side) => Math.max(0, tsWall(d) * side) * (1 - (tsTurn(d) * side > 0 ? clamp(Math.abs(tsTurn(d)) * 36, 0, 1) : 0));
    for (let k = 0; k < 2; k++) {
      const zc = z0 - 10 - k * 20, d = -zc;
      for (const side of [-1, 1]) {
        if (wallAt(d, side) < .45 || tsNearBridge(d, 24) && Math.abs(d - TS_BRIDGE) < 24 && false) continue;
        const v = 1 + Math.floor(tsHash(Math.round(d / 20), side * 5 + 2) * 6), hw = halfW(zc), y0 = gY(side * (hw - .2), zc) - .5, g = (gY(side * (hw - .2), zc + 10) - gY(side * (hw - .2), zc - 10)) / 20;
        const sc = .92 + tsHash(Math.round(d / 20), side + 9) * .2;
        mq.setFromEuler(new THREE.Euler(0, side < 0 ? Math.PI : 0, 0)); const kk = .6 + .4 * zss(.45, .85, wallAt(d, side)); ms.set(sc * kk, kk, 1); mp.set(cx(zc) + side * (hw + 1.2), y0 - 3 * (1 - zss(15, 24, Math.abs(d - TS_BRIDGE))) * 0 - 17 * (1 - zss(15, 24, Math.abs(d - TS_BRIDGE))), zc);
        place.compose(mp, mq, ms); sh.set(1, 0, 0, 0, 0, 1, g, 0, 0, 0, 1, 0, 0, 0, 0, 1);   // y += slope * (z - piece centre)
        const shifted = new THREE.Matrix4().makeTranslation(0, 0, zc).multiply(sh).multiply(new THREE.Matrix4().makeTranslation(0, 0, -zc)).multiply(place);
        const piece_ = FJELL['vegg' + v]; if (piece_) rockParts.push(piece_.clone().applyMatrix4(shifted));
        for (let j = 0; j < 3; j++) if (tsHash(Math.round(d), j * 7 + side) < .42) {   // boulders at the foot, some fallen out into the verge
          const bu = side * (hw + 1.6 + tsHash(Math.round(d) + j, 3) * 3.2), bz = zc + (tsHash(Math.round(d), j) - .5) * 17, bs = .5 + tsHash(j, Math.round(d)) * 1.1;
          const bg = FJELL['stein' + (1 + (j + (side > 0 ? 1 : 0)) % 3)]; if (!bg) continue;
          rockParts.push(bg.clone().applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(cx(bz) + bu, gY(bu, bz) - .25, bz), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, tsHash(j, Math.round(d)) * 6.28, 0)), new THREE.Vector3(bs, bs, bs))));
        }
      }
    }
    if (rockParts.length) { const m = new THREE.Mesh(merge(rockParts), tsRockMat); m.userData.own = true; m.receiveShadow = true; m.castShadow = true; chunk.group.add(m); rockParts.forEach(g => g.dispose()); }
  }
  const STEP = 1.6, N = window.SNOWFX.vnoise, na = new THREE.Vector3(), nb = new THREE.Vector3();
  const stone = (p, q, r, side) => {   // snow lies where the face is flat enough; the rest is rock in slanting bands
    na.subVectors(q, p); nb.subVectors(r, p); na.cross(nb).normalize();
    const mx_ = (p.y + q.y + r.y) / 3, mz = (p.z + q.z + r.z) / 3, flat = Math.abs(na.y), dust = N(mz * .5, mx_ * .7 + side * 9), band = N((mx_ - mz * .18) * .85, mz * .05 + side * 3);
    const snowy = clamp((flat - .36) * 4.5 + (dust - .5) * 2.6, 0, 1);
    tint.copy(rock.dark).lerp(rock.mid, clamp(band * 2.2 - .5, 0, 1)).lerp(rock.light, clamp(band * 3 - 1.9, 0, 1)).multiplyScalar(.9 + N(mz * 1.7, mx_ * 1.9) * .22).lerp(rock.snow, snowy);
    for (const w of [p, q, r]) { pos.push(w.x, w.y, w.z); col.push(tint.r, tint.g, tint.b); }
  };
  if (!FJELL) for (let i = Math.max(0, Math.round(-z0 / STEP)); i < Math.round((-z0 + CH) / STEP); i++) {
    const za = -i * STEP, zb_ = -(i + 1) * STEP;
    for (const side of [-1, 1]) {
      const amp = d => clamp((tsWall(d) * side - .12) / .75, 0, 1) * (1 - (tsTurn(d) * side > 0 ? clamp(Math.abs(tsTurn(d)) * 36, 0, 1) : 0)), aa = amp(-za), ab = amp(-zb_);   // none on the inside of a bend
      if (aa <= 0 && ab <= 0) continue;
      for (let k = 0; k < TS_ROWS; k++) {
        tsCliffPoint(za, side, k / TS_ROWS, aa, a); tsCliffPoint(za, side, (k + 1) / TS_ROWS, aa, b); tsCliffPoint(zb_, side, k / TS_ROWS, ab, c); tsCliffPoint(zb_, side, (k + 1) / TS_ROWS, ab, e);
        if (side > 0) { stone(a, b, c, side); stone(b, e, c, side); } else { stone(a, c, b, side); stone(b, c, e, side); }   // faces towards the run
      }
      if (aa > .85 && tsHash(i, side * 7) < .13) {   // a fringe of icicles under a ledge
        tsCliffPoint(za, side, .22 + (tsHash(i, 3) < .5 ? 0 : .22), aa, a);
        for (let j = 0; j < 5; j++) { const len = .45 + tsHash(i + j, side) * 1.15, g = new THREE.ConeGeometry(.07 + len * .05, len, 5); g.rotateX(Math.PI); ice.push(piece(g, [.5, .75, .85], a.x - side * .25 + (tsHash(j, i) - .5) * .3, a.y - len / 2 + .05, a.z - j * .3)); }
      }
    }
  }
  if (pos.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals(); const m = new THREE.Mesh(g, tsRockMat); m.userData.own = true; m.receiveShadow = true; chunk.group.add(m); }
  // ---- the road's edges: a dark line of bare verge and a ploughed bank of snow, unbroken on both sides
  for (const side of [-1, 1]) {
    const bankP = [], bankC = [], lineP = [], lineC = [], N_ = window.SNOWFX.vnoise;
    const ring = (z, out) => { const hw = halfW(z), lump = (.82 + N_(z * .55, side * 4.3) * .45) * (.5 + .95 * tsDepth(-z)); return [[hw + .02, .06], [hw + .4, .72 * lump], [hw + 1, .86 * lump], [hw + 1.8, .12]].map(([w, h], i) => new THREE.Vector3(cx(z) + side * w, gY(side * (hw - .1), z) + h + out, z)); };
    const push = (p, c, a_, b_, c_, v) => { for (const q of [a_, b_, c_]) { p.push(q.x, q.y, q.z); c.push(v[0], v[1], v[2]); } };
    for (let k = 0; k < CH / 2; k++) {
      const za = z0 - k * 2, zb_ = za - 2; if (-za > RACE_LEN + 70 || -za < 4 || tsNearBridge(-za - 1, 23)) continue;
      const A = ring(za, 0), B = ring(zb_, 0);
      for (let i = 0; i < 3; i++) { const tone = [[.2, .27, .43], [.86, .92, 1], [.62, .71, .9]][i];
        if (side > 0) { push(bankP, bankC, A[i], A[i + 1], B[i], tone); push(bankP, bankC, A[i + 1], B[i + 1], B[i], tone); } else { push(bankP, bankC, A[i], B[i], A[i + 1], tone); push(bankP, bankC, A[i + 1], B[i], B[i + 1], tone); } }
      const hw = halfW(za), hw2 = halfW(zb_), V = (w, z) => new THREE.Vector3(cx(z) + side * w, gY(side * (halfW(z) - .5), z) + .1, z);
      const l0 = V(hw - .55, za), l1 = V(hw + .04, za), l2 = V(hw2 - .55, zb_), l3 = V(hw2 + .04, zb_), dpt = tsDepth(-za), tone = [.04 + .8 * dpt, .06 + .84 * dpt, .11 + .86 * dpt];
      if (side > 0) { push(lineP, lineC, l0, l1, l2, tone); push(lineP, lineC, l1, l3, l2, tone); } else { push(lineP, lineC, l0, l2, l1, tone); push(lineP, lineC, l1, l2, l3, tone); }
    }
    for (const [p, c] of [[bankP, bankC], [lineP, lineC]]) if (p.length) { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3)); g.computeVertexNormals(); const m = new THREE.Mesh(g, tsRoadMat); m.userData.own = true; m.receiveShadow = true; chunk.group.add(m); }
  }
  // ---- natural stone walls along the drop, snow stakes along both edges, and lamps at the turns
  for (let k = 0; k < 10; k++) {
    const z = z0 - 2 - k * 4, d = -z, hw = halfW(z);
    for (const side of [-1, 1]) if ((tsWall(d) * side < -.4 || (tsBendy(d, 2) && Math.sign(tsTurn(d)) !== side)) && !tsNearBridge(d, 24) && k % 2) along((k + side) % 3 ? 'wallA' : 'wallB', side * (hw + 1.25), z, .18);   // stone guards along the drop and round the outside of the hairpins
    if (k % 2 === 0 && d > 10 && !tsNearBridge(d, 22) && d < RACE_LEN - 20) for (const side of [-1, 1]) {
      const u = side * (hw + .55), y = gY(u, z);
      walls.push(piece(new THREE.CylinderGeometry(.045, .055, 1.05, 6), [.05, .06, .08], cx(z) + u, y + .5, z));
      windows.push(piece(new THREE.CylinderGeometry(.06, .06, .14, 6), side < 0 ? [.9, .12, .06] : [1, .55, .1], cx(z) + u, y + .98, z));
    }
  }
  for (const d of [172, 738, 1056, 1336, 1462, 1578, 1742, 1784, 1826, 1964, 2148, 2340, 2526, 2684, 2760]) if (here(-d)) {   // warm light in the turns, on the open side
    const z = -d, side = -Math.sign(tsWall(d)) || (tsTurn(d) > 0 ? -1 : 1), u = side * (halfW(z) + 2.3);
    lantern(u, z, gY(u, z) + 1.7, 4.2); walls.push(piece(new THREE.CylinderGeometry(.07, .1, 1.6, 6), [.12, .08, .06], cx(z) + u, gY(u, z) + .75, z));
  }
  if (here(-34)) { const z = -34, u = -(halfW(z) + 4.2); put('deck', u, z, pathYaw(z), gY(u + 1.9, z) - .12); lantern(u + 1.7, z - 3, gY(u + 1.9, z) + 2.7, 3.4); }   // a viewing place of our own at the top
  // ---- the stone bridge over the gorge, with Stigfossen coming down the mountain beside it
  const zm = -TS_BRIDGE;
  if (here(zm)) {
    const hw = halfW(zm), up = Math.sin(tsHeading(TS_BRIDGE)) >= 0 ? 1 : -1;   // the falls come from the uphill side
    const stoneC = [.2, .22, .25], dark = [.12, .13, .16], SPAN = 23;
    for (const side of [-1, 1]) {
      // parapets: heavy stone posts and rails right along the edge
      for (let t = -SPAN; t <= SPAN + .1; t += 2.3) {
        const z = zm + t, u = side * (halfW(z) + .45), y = gY(side * (halfW(z) - .1), z);
        walls.push(piece(new THREE.BoxGeometry(.55, 1.25, .62), stoneC, cx(z) + u, y + .55, z));
        walls.push(piece(new THREE.BoxGeometry(.7, .16, .76), [.75, .8, .86], cx(z) + u, y + 1.24, z));
        if (t < SPAN - 1) for (const h of [.42, .86]) { const z2 = z + 1.15; walls.push(piece(new THREE.BoxGeometry(.26, .24, 1.75), dark, cx(z2) + u, gY(side * (halfW(z2) - .1), z2) + h, z2)); }
      }
      for (const t of [-SPAN, -SPAN / 3, SPAN / 3, SPAN]) lantern(side * (hw + .45), zm + t, gY(0, zm + t) + 2, 2.8);
      if (side > 0) {   // under the deck: a heavy slab with ribs, and a pier at each end that reaches right down to the road below
        const lowY = cy(-TS_CROSS) - 2, wide = 2 * hw + 3.4, g = (gY(0, zm - SPAN) - gY(0, zm + SPAN)) / (2 * SPAN) * -1;   // the road falls along the bridge, and so does everything under it
        const sloped = (geo, x, y, z) => { geo.translate(x, y, z - zm); geo.applyMatrix4(new THREE.Matrix4().set(1, 0, 0, 0, 0, 1, g, 0, 0, 0, 1, 0, 0, 0, 0, 1)); geo.translate(0, 0, zm); return geo; };
        const deckAt = z => gY(0, z);
        walls.push(sloped(paintBox(wide, 1.9, 2 * SPAN + 2, [.1, .115, .15]), cx(zm), deckAt(zm) - 1.15, zm));
        for (let r_ = -2; r_ <= 2; r_++) walls.push(sloped(paintBox(.9, 1.4, 2 * SPAN, [.16, .18, .22]), cx(zm) + r_ * (hw + .9) / 2, deckAt(zm) - 2.5, zm));
        for (const t of [-SPAN - .5, SPAN + .5]) {
          const top = deckAt(zm + t) - 1.9, h = top - lowY;
          walls.push(piece(new THREE.BoxGeometry(wide + .8, h, 3.6), [.17, .19, .23], cx(zm + t), lowY + h / 2, zm + t));
          for (let r_ = 0; r_ < Math.floor(h / 6); r_++) walls.push(piece(new THREE.BoxGeometry(wide + 1.5, .5, 4.1), [.28, .3, .34], cx(zm + t), top - 1.2 - r_ * 6, zm + t));   // courses of stone
        }
        // on the road far below: warm lamps at the foot of each pier and a string of lights across, so that you know you are passing under it
        for (const t of [-SPAN - .5, SPAN + .5]) for (const sd of [-1, 1]) lantern(sd * (hw + 2.4), zm + t + (t < 0 ? -2.4 : 2.4), lowY + 5.5, 7);
        for (let i = 0; i <= 44; i++) { const t = -SPAN + 2 * SPAN * i / 44, z = zm + t; fairy.push(cx(z) + (i % 2 ? .3 : -.3), lowY + 9.5 - 1.4 * (1 - (2 * i / 44 - 1) ** 2), z); fcol.push(2, 1.4, .6); }
      }
      // the side of the bridge: deck edge, a great arch below it, and the piers
      const p = [], N = 48;
      for (let i = 0; i < N; i++) {
        const q = k => { const t = -SPAN + 2 * SPAN * k / N, z = zm + t, top = gY(side * (halfW(z) - .1), z) + .05, r = Math.min(1, Math.abs(t) / (SPAN - 3.5)); return { x: cx(z) + side * (halfW(z) + .5), z, top, low: top - 1.7 - 14 * (1 - Math.sqrt(Math.max(0, 1 - r * r))) }; };
        const a_ = q(i), b_ = q(i + 1);
        p.push(a_.x, a_.top, a_.z, a_.x, a_.low, a_.z, b_.x, b_.top, b_.z, b_.x, b_.top, b_.z, a_.x, a_.low, a_.z, b_.x, b_.low, b_.z);
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.computeVertexNormals(); paintRGB(g, .17, .19, .23); walls.push(g);
      for (const t of [-SPAN + 1.5, SPAN - 1.5]) walls.push(piece(new THREE.BoxGeometry(1.3, 17, 2.6), stoneC, cx(zm + t) + side * (halfW(zm + t) + .2), gY(0, zm + t) - 9, zm + t));
    }
    const strip = (pts, mat) => {
      const p = [], uv = [], idx = [];
      pts.forEach(([x, y, z, w], i) => { p.push(x - w, y, z, x + w, y, z); uv.push(0, i / (pts.length - 1), 1, i / (pts.length - 1)); });
      for (let i = 0; i < pts.length - 1; i++) { const n = i * 2; idx.push(n, n + 1, n + 2, n + 2, n + 1, n + 3); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat); m.userData.own = true; chunk.group.add(m);
    };
    const probe = new THREE.Vector3(), over = [], fall = [];
    const rockAt = (t, z) => { let u = 1e9, y = 0; for (const dz of [-2.2, -.8, .8, 2.2]) { tsCliffPoint(z + dz, up, t, 1, probe); const w_ = Math.abs(probe.x - cx(z + dz)); if (w_ < u) u = w_; if (Math.abs(dz) < 1) y = probe.y; } return { u: u * up, y }; };
    for (let i = 0; i <= 24; i++) { const k = 1 - i / 24, z = zm - 8 - k * 7, r = rockAt(k * .9, z); over.push({ x: cx(z) + r.u - .9 * up, y: r.y + .2, z }); fall.push([cx(z) + r.u - .9 * up, r.y + .2, z, 2.6 + (1 - k) * 2]); }
    const low = gY(0, zm - 8) - 16;
    { const f = fall[fall.length - 1]; fall.push([f[0] - 1.5 * up, f[1] - 7, zm - 6, f[3] + .4], [cx(zm) + up * (hw + 1.6), low, zm - 4, f[3] + .8]); }
    strip(fall, tsFallMat);
    {   // the river in the bottom of the gorge, running out under the arch
      const p = [], uv = [], idx = [], N = 20;
      for (let i = 0; i <= N; i++) { const x = cx(zm) + up * (hw + 3 - i * (2 * hw + 26) / N), z = zm - 4 + Math.sin(i * .7) * 1.4, y = low - i * .12; p.push(x, y, z - 4.2, x, y, z + 4.2); uv.push(0, i / N * 3, 1, i / N * 3); }
      for (let i = 0; i < N; i++) { const n = i * 2; idx.push(n, n + 1, n + 2, n + 2, n + 1, n + 3); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); const m = new THREE.Mesh(g, tsFallMat); m.userData.own = true; chunk.group.add(m);
    }
    for (let i = 0; i < 60; i++) {
      const q = over[1 + Math.floor(tsHash(i, 5) * (over.length - 2))], sd = tsHash(i, 9) < .5 ? -1 : 1, len = .45 + tsHash(i, 3) * 1.3, g = new THREE.ConeGeometry(.1 + len * .08, len, 6); g.rotateX(Math.PI);
      ice.push(piece(g, [.42, .68, .8], q.x + up * (.35 + tsHash(i, 4) * .4), q.y - len / 2 + .2, q.z + sd * (.5 + tsHash(i, 2) * 2)));
    }
    for (const dz of [-SPAN, SPAN]) for (let i = 0; i <= 30; i++) { const t = i / 30, u = -hw - .5 + t * (2 * hw + 1), y = gY(0, zm + dz) + 7.6 - 1.1 * (1 - (2 * t - 1) ** 2); fairy.push(cx(zm + dz) + u, y, zm + dz); fcol.push(2, 1.35, .6); }
  }
  // ---- along the road: viewing platforms on the open side, mountain cairns with a lantern, timber huts in the lower valley (no random stream: placed by distance)
  for (const d of [610, 1130, 2290]) if (here(-d) && !tsNearBridge(d, 40) && tsDepth(d) > 0) {
    const z = -d, side = -Math.sign(tsWall(d)) || -1, u = side * (halfW(z) + 4.2);
    put('deck', u, z, pathYaw(z) + (side > 0 ? Math.PI : 0), gY(u - side * 1.9, z) - .12); lantern(u - side * 1.7, z - 3, gY(u - side * 1.9, z) + 2.7, 3.4);
    put('bench', side * (halfW(z) + 2.8), z + 2, pathYaw(z) + (side > 0 ? Math.PI : 0), gY(side * (halfW(z) + 2.8), z) + .08);
  }
  for (const d of [250, 420, 560, 770, 930, 1050, 1180, 1390, 1530, 1650, 1900, 2060, 2210, 2430, 2580, 2740]) if (here(-d) && !tsNearBridge(d, 30)) {   // a cairn, as on the Norwegian mountain roads
    const z = -d, side = -Math.sign(tsWall(d)) || (d % 3 ? 1 : -1), u = side * (halfW(z) + 3.2 + tsHash(d, 4) * 1.4), x = cx(z) + u, y = gY(u, z) - .05;
    walls.push(piece(new THREE.CylinderGeometry(.62, .78, .42, 7), [.26, .28, .32], x, y + .18, z, tsHash(d, 1) * 3));
    walls.push(piece(new THREE.CylinderGeometry(.46, .6, .38, 7), [.3, .32, .36], x, y + .56, z, tsHash(d, 2) * 3));
    walls.push(piece(new THREE.CylinderGeometry(.3, .42, .36, 6), [.34, .36, .4], x, y + .92, z, tsHash(d, 3) * 3));
    walls.push(piece(new THREE.CylinderGeometry(.26, .36, .12, 6), [.9, .95, 1], x, y + 1.16, z));   // snow on top
    lantern(u, z, y + 1.5, 2.4);
  }
  for (const [d, side, name, off] of [[2420, -1, 'husRed', 15], [2490, 1, 'stallGreen', 12], [2580, -1, 'husWhite', 17], [2650, 1, 'husOchre', 14], [2730, -1, 'stallRed', 13]]) if (here(-d)) {
    const z = -d, u = side * (halfW(z) + off); put(name, u, z, pathYaw(z) - side * Math.PI / 2, gY(u, z) - .2, 1.05); lantern(side * (halfW(z) + off - 5), z, gY(u, z) + 2.4, 5);
  }
  // ---- the jumps: one big kicker, and a soft hump
  for (const jp of TS_JUMPS) {
    const zj = -(jp.d - jp.L / 2); if (!here(zj)) continue;
    const u = clamp(freeLine(zj), -1.5, 1.5), W = jp.big ? 7.4 : 6.4;
    chunk.ramps.push(jp.big ? { z: zj, u, w: W, L: jp.L, H: jp.H, big: true } : { z: zj, u, w: W, L: jp.L, H: jp.H, soft: true });
    ramps.push(hoppRampGeo(u, zj, W, jp.L, jp.H, !jp.big));
    for (const sd of [-1, 1]) { const f = flagProto.clone(), fu = u + sd * (W / 2 + 1.2); xf(f, cx(zj) + fu, gY(fu, zj), zj, 0, 0, 0, 1.4); walls.push(f); }
  }
  // ---- down in the valley: a few small timber houses well off the run, the finish gate and the great tree beyond it
  for (const [d, side, name, off] of [[2828, 1, 'stallRed', 13], [2862, -1, 'husOchre', 15], [2915, 1, 'husRed', 16], [2956, -1, 'stallGreen', 12], [3050, 1, 'husWhite', 17], [3068, -1, 'husRed', 18]]) if (here(-d)) {
    const z = -d, u = side * (halfW(z) + off); put(name, u, z, pathYaw(z) - side * Math.PI / 2, gY(u, z) - .2, 1.05); lantern(side * (halfW(z) + off - 5), z, gY(u, z) + 2.4, 5);
  }
  if (here(-3068)) { put('xmas', 0, -3068, 0, gY(0, -3068) - .2, 1.2); lantern(0, -3068, gY(0, -3068) + 7, 13); }
  if (RACE && index === RACE_LEN / CH && HOPP && HOPP.portal) { const g = HOPP.portal.clone(), z = -RACE_LEN; xf(g, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.15); walls.push(g); if (HOPP.portalWin) { const w = HOPP.portalWin.clone(); xf(w, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.15); windows.push(w); } }
  const mesh = (list, mat, shadow) => { if (!list.length) return; const m = new THREE.Mesh(merge(list), mat); m.userData.own = true; m.receiveShadow = true; m.castShadow = !!shadow; chunk.group.add(m); list.forEach(g => g.dispose()); };
  mesh(walls, vcMat, true); mesh(ramps, hoppSideMat); mesh(windows, flWinMat); mesh(ice, tsIceMat);
}
/* ---- the view: great snow peaks all round ---- */
let tsFar = null;
function makeTsFar() {
  const root = new THREE.Group(), vc = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide });
  vc.userData.noBend = true;   // the far peaks are not part of the road
  const mesh = (pos, col, idx) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); const m = new THREE.Mesh(g, vc); root.add(m); return m; };
  const mountain = (cxm, z, wide, high, base, seed, low, top, jag, haze = 0) => {   // one range: ridges and spurs, lit from the front right (warm) with blue shade, bare rock where it is steep, snow where it is gentle, fading into the mist with distance
    const N_ = window.SNOWFX.vnoise, COLS = 160, ROWS = 14, pos = [], col = [], idx = [], c = new THREE.Color(), cl = new THREE.Color(low), ct = new THREE.Color(top), rock = new THREE.Color(0x394457), mist = new THREE.Color(0x8aa4bd), warm = new THREE.Color(1.25, .86, .66), shade = new THREE.Color(.5, .62, .95);
    const crest = []; for (let i = 0; i <= COLS; i++) { const t = i / COLS, env = Math.pow(Math.sin(Math.PI * t), .8), ridgeN = Math.pow(1 - Math.abs(N_(t * 9 + seed, 3.3) * 2 - 1), 2.2); crest.push(base + high * env * (.5 + .6 * N_(t * 4.3 + seed, 1.7) + .22 * N_(t * 13 + seed, 5.1) + .35 * ridgeN + .2 * Math.pow(1 - Math.abs(N_(t * 21 + seed, 2.2) * 2 - 1), 3) + .09 * Math.pow(1 - Math.abs(N_(t * 47 + seed, 6.6) * 2 - 1), 3)) + (N_(t * 38 + seed, 9.3) - .5) * jag * env); }
    const at = (i, r) => { const f = r / ROWS, t = i / COLS; return new THREE.Vector3(cxm + (t - .5) * wide, lerp(base - 120, crest[i], f), z - f * (crest[i] - base + 120) * .6 + (N_(t * 9 + seed, f * 6) - .5) * 50 * f + (N_(t * 27 + seed, f * 14 + 3) - .5) * 16 * f * f); };
    const P_ = []; for (let i = 0; i <= COLS; i++) { P_.push([]); for (let r = 0; r <= ROWS; r++) P_[i].push(at(i, r)); }
    const L = new THREE.Vector3(.55, .5, .67).normalize(), du = new THREE.Vector3(), dv = new THREE.Vector3(), nn = new THREE.Vector3();
    for (let i = 0; i <= COLS; i++) for (let r = 0; r <= ROWS; r++) {
      const f = r / ROWS, t = i / COLS, p = P_[i][r];
      du.subVectors(P_[Math.min(COLS, i + 1)][r], P_[Math.max(0, i - 1)][r]); dv.subVectors(P_[i][Math.min(ROWS, r + 1)], P_[i][Math.max(0, r - 1)]); nn.crossVectors(dv, du).normalize(); if (nn.z < 0) nn.negate();
      const slope = 1 - Math.abs(nn.y), strata = N_(t * 7 + seed, f * 5 + p.z * .01) * .6 + N_(t * 21, f * 12 + seed) * .4, snow = clamp(((f - .34) * 2.2 + (nn.y - .3) * 1.6 + (strata - .5) * 1.1) * 2.2 - .15, 0, 1);
      c.copy(cl).lerp(rock, clamp(strata * 1.3, 0, 1) * .5).lerp(ct, snow * .9);
      const lit = clamp(nn.dot(L) * 1.9 - .12, 0, 1); c.multiply(shade.clone().lerp(warm, lit));
      c.multiplyScalar((.86 + .3 * N_(t * 38 + seed, f * 5)) * (.7 + .6 * N_(t * 9 + seed * 2, f * 34)));   // gullies running down and bands of strata across: the faces read as rock, not as a smooth curtain
      c.lerp(mist, clamp(haze + (1 - f) * .5 * (1 - slope), 0, .85));
      pos.push(p.x, p.y, p.z); col.push(c.r, c.g, c.b);
    }
    for (let i = 0; i < COLS; i++) for (let r = 0; r < ROWS; r++) { const a = i * (ROWS + 1) + r, b = a + ROWS + 1; idx.push(a, b, a + 1, a + 1, b, b + 1); }
    return mesh(pos, col, idx);
  };
  for (let i = 0; i < 9; i++) {   // a ring of peaks in three layers of depth, so that there is mountain whichever way the road is heading
    const g = new THREE.Group(); g.rotation.y = i / 9 * Math.PI * 2; root.add(g);
    g.add(mountain(0, -640 - (i % 2) * 50, 760, 300 + [60, 0, 110, 30, 80][i % 5], -90, 5 + i * 23, 0x3e5278, 0xc9d3e8, 44, .4));   // far: tall, pale and hazy
    g.add(mountain(0, -420 - (i % 3) * 40, 520, 150 + [30, 0, 60, 14, 44][i % 5], -62 - (i % 2) * 14, 11 + i * 18, [0x2e4060, 0x3c5478, 0x263650][i % 3], [0xb4c4dc, 0xa4b8d3, 0xc2cfe2][i % 3], 40, .18));   // middle
    g.add(mountain(0, -250 - (i % 2) * 30, 380, 70 + [22, 0, 36, 10, 28][i % 5], -52, 3 + i * 31, 0x223148, 0x93a8c6, 28, 0));   // near ridges, dark and sharp
  }
  root.traverse(o => { o.frustumCulled = false; }); scene.add(root); return root;
}
function updateTsFar(dt) {
  tsFallMat.uniforms.uT.value = (tsFallMat.uniforms.uT.value + dt) % 600;
  const show = LV.id === 'trollstigen' && !PICK;
  if (!show) { if (tsFar) tsFar.visible = false; alpineHide('trollstigen'); return; }
  skyline.visible = false;
  if (alpineUpdate('trollstigen', 0, -.14, tsHeading(-P.z))) { if (tsFar) tsFar.visible = false; return; }   // the baked walls of Trolltindene, turned with the hairpins like the old ring
  tsFar = tsFar || makeTsFar(); tsFar.visible = true;
  tsFar.position.set(camera.position.x, camera.position.y - 62, camera.position.z); tsFar.rotation.y = tsHeading(-P.z);
}
function updateFloyenFar(dt) {
  const show = LV.id === 'floyen' && !PICK && !!FLOY;
  if (!show) { if (flFar) { flFar.visible = false; flCar.visible = false; } flCarD = 40; return; }
  if (!flFar) {
    flFar = new THREE.Group();
    // a calm backdrop in the blue hour: rounded snowy ridges that fade down into pale mist, so there is never a dark hole below them
    const mist = new THREE.Color(0x8795c6);
    const ridge = (z, base, amp, seed, crest, firs) => {
      let k = seed; const rn = () => (k = (k * 16807) % 2147483647, (k - 1) / 2147483646);
      const N = firs ? 300 : 120, pos = [], col = [], idx = [], top = new THREE.Color(crest);
      for (let i = 0; i <= N; i++) {
        const x = -760 + 1520 * i / N;
        const y = base + amp * (.62 * Math.sin(x * .0093 + seed) + .38 * Math.sin(x * .023 + seed * 2.7)) + (firs && i % 2 ? 1 + rn() * 3.2 : 0);
        for (const [yy, c] of [[y, top], [y - 26, top.clone().lerp(mist, .62)], [-420, mist]]) { pos.push(x, yy, 0); col.push(c.r, c.g, c.b); }
      }
      for (let i = 0; i < N; i++) for (let r = 0; r < 2; r++) { const a = i * 3 + r, b = a + 1, d = a + 3, e = d + 1; idx.push(a, b, d, b, e, d); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide })); m.position.z = z; flFar.add(m);
    };
    ridge(-330, 46, 20, 11, 0x6a79ae, false);   // far mountains
    ridge(-190, 22, 13, 3, 0x4d5e94, false);    // the hills across the fjord
    ridge(-60, -4, 7, 23, 0x34477a, true);      // a wooded ridge nearest to you
    const pos = [], col = []; let q = 91; const rr = () => (q = (q * 16807) % 2147483647, (q - 1) / 2147483646);
    for (let i = 0; i < 110; i++) {   // a few windows far away, in small clusters
      const cl = [-190, -96, -12, 74, 168][i % 5], w = .45 + rr() * .6; pos.push(cl + (rr() - .5) * 52, -19 + Math.pow(rr(), 2) * 12, -52); col.push(2.2 * w, 1.5 * w, .7 * w);
    }
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); pg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    flFar.add(new THREE.Points(pg, new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, fog: false })));
    flFar.traverse(o => { o.frustumCulled = false; }); scene.add(flFar);
    flCar = new THREE.Group(); const body = new THREE.Mesh(FLOY.car, vcMat); body.castShadow = true; flCar.add(body, new THREE.Mesh(FLOY.carWin, flWinMat)); scene.add(flCar);
  }
  skyline.visible = false;
  const d = Math.max(0, -P.z), p = clamp(d / 1600, 0, 1);
  flFar.visible = true;   // the same calm backdrop the whole way down: nothing pops in or out
  camera.getWorldDirection(_flDir);   // steep drop or flat stretch: the town follows your eyes, gently
  const want = clamp(Math.asin(clamp(_flDir.y, -1, 1)) + FL_VIEW.up, FL_VIEW.lo, FL_VIEW.hi); flAngle = flAngle === null || state !== 'play' ? want : damp(flAngle, want, 2.2, dt);
  const away = lerp(FL_VIEW.z0, FL_VIEW.z1, p);
  flFar.position.set(camera.position.x * .92 - lerp(54, 12, p), camera.position.y + Math.tan(flAngle) * away, camera.position.z - away);
  flFar.rotation.x = FL_VIEW.tilt; flFar.scale.setScalar(lerp(.95, 1.14, p));
  // the funicular car glides down beside you from the top
  flCar.visible = d < 430;
  if (state === 'play') flCarD = Math.min(405, flCarD + dt * 15); else flCarD = 46;
  const z = -flCarD, u = halfW(z) + 6.4;
  flCar.position.set(cx(z) + u, gY(u, z) + .45, z); flCar.rotation.set(pathPitch(z), pathYaw(z), 0, 'YXZ');
}
/* ---- Alpine backdrop: three rings of baked mountain meshes (near / mid / far) made by tools/blender/generate_alpine_mountains.py -> models/alpine/*.glb.
   The rings follow the camera like the older far views (nothing to walk up to), one shared lit material with vertex colour = albedo only, so the sun, the
   sunset and the haze all come from the renderer. Loaded the first time a course that uses it is ridden.  ?mtn=low|med|high|off   (off = the old far view)
   Tune live: __alpine.levels.zermatt.s / .y / .yaw, __alpine.U.uHazeK.value */
const ALPINE = {
  levels: { zermatt: { v: 'zermatt', s: .1, hy: 1.1, drop: 162, yaw: 0, turn: .3, gain: 1.5, haze: 0xd7c6e0, hazeK: .0005 },
  grindelwald: { v: 'grindelwald', s: .1, hy: 1.1, drop: 177, yaw: 0, turn: .2, gain: 1.5, haze: 0xc3cbe6, hazeK: .0005 },
  niseko: { v: 'niseko', lm: true, s: .1, hy: 1.1, drop: 239, yaw: 0, turn: 0, gain: 1.6, haze: 0xc9d3ea, hazeK: .0005 },
  trollstigen: { v: 'trollstigen', s: .1, hy: 1.0, drop: 59, skip: ['near'], yaw: 0, turn: 0, gain: 1.45, haze: 0x5d6f96, hazeK: .0003 },
  dolomittene: { v: 'dolomittene', lm: true, rock: 0x9c9288, s: .1, hy: 1.0, drop: 172, yaw: 0, turn: .15, gain: 1.4, haze: 0xd8b0c0, hazeK: .0005 },
  lofoten: { v: 'lofoten', skip: ['near', 'far'], s: .1, hy: 1.6, drop: 85, yaw: 0, turn: 0, gain: 1.25, haze: 0x2a4a66, hazeMix: .6, tint: 0xb4c8ff, hazeK: .0005 } },   // hazeMix: share of the course's own haze colour over the sky's horizon (Lofoten's aurora horizon turned the range green)   // s: metres -> game units (the ring is 0.5-15 km), hy: extra vertical squash, gain: brightness of the baked albedo, haze: the colour the far rings melt into, drop: how far (units) under the camera the valley floor sits; fixed, so the range holds still against the horizon however the camera tips, yaw: turns the view, turn: extra yaw over the run (0..1 = start..finish), so the landmark drifts round as you ride
  presets: { low: { near: 'lod2', mid: 'lod1', far: 'lod0' }, med: { near: 'lod1', mid: 'lod0', far: 'lod0' }, high: { near: 'lod0', mid: 'lod0', far: 'lod0' } },
  q: new URLSearchParams(location.search).get('mtn') || 'high', root: null, v: null, loading: null, mat: null, tris: 0,
  U: { uHazeCol: { value: new THREE.Color(0x8f9fcc) }, uHazeK: { value: .0018 }, uHazeMax: { value: .94 }, uRock: { value: new THREE.Color(0x3b3936) }, uGlowC: { value: new THREE.Color(0xffa070) }, uGlowK: { value: 0 } },   // haze: 16 % at 100 units, 42 % at 300, 76 % at 800
};
window.__alpine = ALPINE;
function alpineMat() {
  if (ALPINE.mat) return ALPINE.mat;
  const m = ALPINE.mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .92, metalness: 0, fog: false });
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, ALPINE.U);
    sh.vertexShader = 'varying vec3 vLP, vLN;\n' + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  vLP = position; vLN = objectNormal;');
    // snow and rock per pixel: the baked vertex colour is far too coarse on the mid and far rings (100 m+ between vertices), so it only says roughly where
    // snow lies; slope + noise in the mesh's own metres draw the crisp edge, the gullies and the rock texture. Then haze: contrast and colour go first,
    // then the sky's own horizon colour (aerial perspective), so the range melts into the sky that is actually behind it.
    sh.fragmentShader = `uniform vec3 uHazeCol, uRock, uGlowC; uniform float uHazeK, uHazeMax, uGlowK; varying vec3 vLP, vLN;
float _hs(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float _vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(_hs(i), _hs(i + vec2(1, 0)), f.x), mix(_hs(i + vec2(0, 1)), _hs(i + 1.), f.x), f.y); }
` + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
  { vec3 vc = diffuseColor.rgb; float lum = dot(vc, vec3(.299, .587, .114)); vec3 n = normalize(vLN);
    vec2 q = vLP.xz + vLP.y * .35; float f = _vn(q / 240.) * .55 + _vn(q / 61.) * .3 + _vn(q / 15.) * .15, g = _vn(q / 6.5 + 7.);
    float s = clamp(lum * 1.15 + (n.y - .72) * 1.7 + (f - .5) * .9, 0., 1.), snow = smoothstep(.44, .56, s);
    vec3 rock = uRock * (.6 + .55 * f) * (.8 + .35 * g) * (1. + .12 * sin(vLP.y / 23. + f * 5.));   // strata, crevices
    vec3 sn = vec3(.88, .92, 1.) * (.92 + .08 * f) + uGlowC * uGlowK * smoothstep(1200., 3600., vLP.y);   // alpenglow only on the high summits
    diffuseColor.rgb = mix(rock, sn, snow) * diffuse; }`).replace('#include <opaque_fragment>',
      'float _h = min(1.0 - exp(-length(vViewPosition) * uHazeK), uHazeMax); float _l = dot(outgoingLight, vec3(.299, .587, .114));\n  outgoingLight = mix(mix(outgoingLight, vec3(_l), _h * .3), uHazeCol, _h);\n#include <opaque_fragment>');
  };
  return m;
}
function alpineEnsure(id) {   // true when the rings for this course are in the scene and ready
  const L = ALPINE.levels[id]; if (!L || ALPINE.q === 'off') return false;
  if (ALPINE.root && ALPINE.v === L.v) return true;
  if (ALPINE.loading) return false;
  const pre = ALPINE.presets[ALPINE.q] || ALPINE.presets.high, names = ['near', 'mid', 'far'].concat(L.lm ? ['landmark'] : []);   // lm: a fine mesh of the signature summit (Tre Cime)
  ALPINE.loading = Promise.all(names.map(l => new GLTFLoader().loadAsync(l === 'landmark' ? `models/alpine/${L.v}_landmark.glb` : `models/alpine/${L.v}_${l}_${pre[l]}.glb`))).then(gl => {
    if (ALPINE.root) { scene.remove(ALPINE.root); ALPINE.root.traverse(o => o.geometry && o.geometry.dispose()); }
    const root = new THREE.Group(); ALPINE.tris = 0;
    gl.forEach((g, i) => g.scene.traverse(o => {
      if (!o.isMesh) return;
      o.material = alpineMat(); o.userData.layer = names[i]; o.renderOrder = names[i] === 'landmark' ? -4 : i - 3; o.castShadow = o.receiveShadow = false;   // near first, so the far rings lose the depth test early (no overdraw); far mountains never cast or get shadows
      o.geometry.computeBoundingSphere(); ALPINE.tris += o.geometry.index.count / 3; root.add(o.parent === g.scene ? o : o.clone());
    }));
    root.visible = false; scene.add(root); ALPINE.root = root; ALPINE.v = L.v; ALPINE.loading = null;
  }).catch(e => { console.warn('[alpine]', e); ALPINE.q = 'off'; ALPINE.loading = null; });
  return false;
}
const _alpDir = new THREE.Vector3(), _alpC = new THREE.Color();
function alpineUpdate(id, p, ang, yaw2) {   // yaw2: extra turn from the course itself (Trollstigen's hairpins)   // each frame while the course is on: keep the rings around the camera. false = not ready (or off), draw the old view
  if (!alpineEnsure(id)) return false;
  camera.getWorldDirection(_alpDir); if (_alpDir.z > .25 || document.body.classList.contains('finished')) { alpineHide(id); return true; }   // looking back up the hill, or the finish view (low camera tipped up at the riders): any backdrop pinned under the camera hangs in the air above the slope, so neither the rings nor the old far view (true = caller hides it): sky over the crest
  const L = ALPINE.levels[id], r = ALPINE.root; r.visible = true; cityGlow.visible = false;
  const SG = sky.material.uniforms.uGlow; if (SG) { ALPINE.glow0 = ALPINE.glow0 || SG.value.clone(); SG.value.set(L.glow || 0x34466e); }   // the simple sky's horizon glow is the park's town light (brown-orange): over the mountains it read as a red sky, so dusk blue instead
  for (const o of r.children) o.visible = !(L.skip && L.skip.includes(o.userData.layer));   // skip: layers a course does without (Trollstigen has its own valley walls close by)   // the town's orange glow belongs to the park: over the mountains it stained the sky brown-red
  r.scale.set(L.s, L.s * (L.hy || 1), L.s); r.rotation.y = L.yaw + (L.turn || 0) * (p || 0) + (yaw2 || 0); const ref = cy(-RACE_LEN * .5); let y0 = camera.position.y - L.drop + .1 * (ref - camera.position.y);   // the rings are a 1:10 miniature: following the camera 90 % in height gives true parallax (the range rises a little as you ride down), and never follows its pitch — that made it bob up to 1 km and lift off the ground on crests
  const az = -RACE_LEN * .5, ax = cx(az), k = Math.min(.1, (L.skip && L.skip.includes('near') ? 50 : 25) / Math.max(1, RACE_LEN * .5)); r.position.set(camera.position.x + k * (ax - camera.position.x), y0, camera.position.z + k * (az - camera.position.z));   // follow 90 % across and along too, so the 1:10 model moves like the real range 10x as far off (100 % made it slide along with you); where the near ring is on (inner edge 50 units) the shift is held to 25 units (50 without it; the mid ring starts at 200) so you never ride into it
  const SU = window.__gfx && window.__gfx.sky && window.__gfx.sky.U;   // haze = the live horizon of the sky mood (falls back to the course's own colour)
  if (SU && SU.uHor) { ALPINE.U.uHazeCol.value.copy(SU.uHor.value).lerp(SU.uMidF ? SU.uMidF.value : SU.uHor.value, .15); if (L.hazeMix) ALPINE.U.uHazeCol.value.lerp(_alpC.set(L.haze), L.hazeMix); } else ALPINE.U.uHazeCol.value.set(L.haze);
  ALPINE.U.uRock.value.set(L.rock || 0x3b3936); if (SU && SU.uWarm) { ALPINE.U.uGlowC.value.copy(SU.uWarm.value); ALPINE.U.uGlowK.value = .14 * (SU.uWk ? SU.uWk.value : .5); } ALPINE.U.uHazeK.value = L.hazeK || .0018; alpineMat().color.set(L.tint || 0xffffff).multiplyScalar(L.gain || 1); /* tint: the aurora light turned Lofoten's range green, a cool cast puts it back to moonlit blue */ return true;
}
function alpineHide(id) { if (ALPINE.root && ALPINE.levels[id] && ALPINE.levels[id].v === ALPINE.v) { ALPINE.root.visible = false; if (ALPINE.glow0 && sky.material.uniforms.uGlow) sky.material.uniforms.uGlow.value.copy(ALPINE.glow0); } }   // only the course that owns the rings may hide them
/* ---- Zermatt – Matterhorn: the models (tools/blender/zermatt.py -> models/zermatt.js, loaded the first time the course is ridden),
   what stands along the run (own random stream: no other course is touched) and the view: the mountain and the rack train ---- */
let ZERM = null, zmAsked = null;
function loadZermatt() {
  if (ZERM) return Promise.resolve();
  return zmAsked || (zmAsked = loadScript('models/zermatt.js').then(() => {
    ZERM = new Proxy({}, { get: (c, k) => c[k] || (window.ZERMATT_PACK && window.ZERMATT_PACK[k] ? (c[k] = packedGeo(window.ZERMATT_PACK[k])) : null) });
  }).catch(e => { zmAsked = null; console.warn('[zermatt] the models would not load', e); }));
}
/* fill layer (v2): [model, distance, side (-1 left, 1 right), offset beyond the lane edge, options]. The rack railway and its ledge take the right side up to ZM_RAIL, so things there stand beyond it. */
const ZM_FILL = [
  ['skiltGornergrat', 36, -1, 6.6, { turn: .5, r: .8, sc: 1.3 }], ['skiltRotenboden', 236, -1, 4.4, { turn: .5, r: .8, sc: 1.3 }], ['skiltRiffelberg', 566, -1, 4.4, { turn: .5, r: .8, sc: 1.3 }], ['skiltRiffelalp', 1040, -1, 4.4, { turn: .5, r: .8, sc: 1.3 }],
  ['skiltFindeln', 1236, -1, 4.6, { turn: .5, r: .8, sc: 1.3 }], ['skiltZermatt', 1640, 1, 4.4, { turn: .5, r: .8, sc: 1.3 }],
  ['vei', 120, 1, 11.5, { turn: .3, sc: 1.3 }], ['vei', 560, 1, 11, { turn: .3, sc: 1.3 }], ['vei', 700, -1, 3.8, { turn: .3, sc: 1.3 }], ['vei', 1440, 1, 4.6, { turn: .3, sc: 1.3 }], ['vei', 1860, -1, 4.6, { turn: .3, sc: 1.3 }],
  ['kors', 96, -1, 9, {}], ['kors', 285, -1, 8, {}], ['kors', 662, 1, 12, {}], ['kors', 944, -1, 3.6, {}], ['kors', 1292, 1, 7, {}], ['kors', 1522, -1, 7.5, {}],
  ['bildestokk', 392, -1, 3.6, {}], ['bildestokk', 812, 1, 12, {}], ['bildestokk', 1078, -1, 3.6, {}], ['bildestokk', 1470, 1, 7, {}], ['bildestokk', 1730, -1, 7, {}],
  ['hjelle', 150, 1, 13, { turn: 0, r: 2.2 }], ['hjelle', 505, 1, 13, { turn: 0, r: 2.2 }], ['hjelle', 770, 1, 13, { turn: 0, r: 2.2 }], ['hjelle', 1005, 1, 13, { turn: 0, r: 2.2 }], ['hjelle', 600, 1, 14, { turn: 0, r: 2.2 }],
  ['ved', 340, 1, 13, { r: .8 }], ['ved', 930, 1, 13, { r: .8 }], ['ved', 1020, 1, 15, { r: .8 }],
  ['brunn', 1330, -1, 4.2, { turn: 0, add: Math.PI / 2 }], ['brunn', 1655, 1, 4.4, { turn: 0, add: Math.PI / 2 }], ['brunn', 1890, -1, 4.4, { turn: 0, add: Math.PI / 2 }],
  ['hotell', 1150, -1, 11, { turn: 0, r: 4.5, add: Math.PI / 2 }],
  ['stadel1', 215, 1, 15, { turn: Math.PI / 2, r: 3 }], ['stadel2', 455, 1, 14, { turn: Math.PI / 2, r: 3 }], ['chalet3', 745, 1, 17, { turn: Math.PI / 2, r: 4 }], ['stadel1', 830, 1, 15, { turn: Math.PI / 2, r: 3 }], ['chalet2', 985, 1, 16, { turn: Math.PI / 2, r: 4 }]];
const ZM_FENCES = [[110, 230, -1, 2.7], [150, 300, 1, 3.1], [400, 560, -1, 2.7], [420, 520, 1, 3.1], [560, 700, 1, 3.1], [620, 770, -1, 2.7], [790, 975, 1, 3.1], [820, 960, -1, 2.7], [1000, 1085, -1, 2.7], [1000, 1090, 1, 3.1], [1215, 1310, 1, 3.6], [1420, 1500, -1, 3.4], [1700, 1790, 1, 3.6]];
const ZM_STRINGS = [145, 230, 315, 400, 485, 570, 655, 740, 825, 910, 995, 1235, 1320, 1405, 1490, 1575];
const ZM_CROSS = [480, 880, 1270];   // a lift line crossing over the way: two pylons and the cable, with a cabin in the middle   // poles with a string of lights across the way
const zmMastD = k => 150 + 70 * k, ZM_MASTS = 14, zmMastL = k => 1150 + 80 * k, ZM_MASTS_L = 7, zmPoleD = k => 24 + 36 * k, ZM_POLES = 29;
function cableGeo(a, b, th, c) {   // a thin dark bar from a to b with the same attributes as the packed models
  const g = new THREE.BoxGeometry(th, th, a.distanceTo(b)).toNonIndexed(); g.deleteAttribute('uv'); const n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set(c, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.applyMatrix4(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), b.clone().sub(a).normalize()), new THREE.Vector3(1, 1, 1))); return g;
}
const ZM_ROWS = {   // what stands beside the way, by stretch: seven slots that repeat
  z_alp: ['chalet2', 'chalet4', 'stadel2', 'wall', 'chalet1', null, 'wall'], z_findeln: ['stadel1', 'stadel2', 'chalet3', 'stadel1', 'wall', 'stadel2', null],
  z_by: ['chalet1', 'chalet4', 'chalet2', 'chalet3', 'chalet4', 'wall', 'chalet1'], z_marked: ['chalet4', 'chalet1', null, 'chalet2', 'wall', 'chalet3', null] };
function zermattChunk(chunk, index, z0, fairy, fcol) {
  if (!ZERM) return;
  let s = (Math.abs(index * 6577 + runSalt * 11) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);   // its own stream
  const solid = [], windows = [], ramps = [];
  const here = z => z <= z0 && z > z0 - CH;
  const ground = (u, z, r = 2.6) => Math.min(drawnY(u, z), drawnY(u - r, z), drawnY(u + r, z), drawnY(u, z - r), drawnY(u, z + r)) - .12;
  const put = (pack, name, u, z, ry, y, sc = 1, pitch = 0) => {
    const g = pack && pack[name]; if (!g) return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(cx(z) + u, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, ry, 0, 'YXZ')), new THREE.Vector3(sc, sc, sc));
    solid.push(g.clone().applyMatrix4(M)); const w = pack[name + 'Win']; if (w) windows.push(w.clone().applyMatrix4(M));
  };
  const lantern = (u, z, y, sc = 2.2) => { const g = new THREE.Sprite(lampGlowMat); g.position.set(cx(z) + u, y, z); g.scale.setScalar(sc); chunk.group.add(g); };
  const lights = (z, a, b, top, sag, n = 34) => {   // a string of lights across the way
    for (let i = 0; i <= n; i++) { const t = i / n, u = a + (b - a) * t, y = gY(0, z) + top - sag * (1 - (2 * t - 1) ** 2); fairy.push(cx(z) + u, y, z); const c = FAIRY[i % 2 ? 1 : 0]; fcol.push(1.9, 1.35 + (i % 3) * .08, .55 + c.b * .1); }
  };
  // two humps of snow to jump from
  for (const j of ZM_JUMPS) {   // kickers: big ones with a long hang, and soft humps
    const zc = -(j.d - j.L / 2); if (!here(zc)) continue;
    const u = freeLine(zc), W = j.big ? 8.2 : 7.4;
    chunk.ramps.push(j.big ? { z: zc, u, w: W, L: j.L, H: j.H, big: true } : { z: zc, u, w: W, L: j.L, H: j.H, soft: true });
    ramps.push(hoppRampGeo(u, zc, W, j.L, j.H, !j.big));
    for (const sd of [-1, 1]) { const f = flagProto.clone(), fu = u + sd * (W / 2 + 2.2); xf(f, cx(zc) + fu, gY(fu, zc), zc, 0, 0, 0, 1.3); chunk.group.add(new THREE.Mesh(f, vcMat)); }
  }
  // the rack railway beside the way down from the top, and a cairn now and then to show the way
  for (let k = 0; k < 10; k++) { const z = z0 - 2 - k * 4, d = -z; if (d > 8 && d < ZM_RAIL) { const u = halfW(z) + 6.4; put(FLOY, 'rails', u, z, pathYaw(z), gY(u, z) + .04, 1, pathPitch(z)); } }
  { const z = z0 - 14, d = -z, side = index % 2 ? 1 : -1; if (d > 60 && d < 1000) { const u = side * (halfW(z) + 2.2); put(ZERM, 'varde', u, z, R() * 6, ground(u, z, .5) + .05, 1.1); } }
  // the summit station on the left, with the flag
  if (here(-60)) { const z = -60, u = -(halfW(z) + 13); put(ZERM, 'station', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 5), 1.1); lantern(u + 7, z + 3, ground(u + 7, z) + 3.4, 6); }
  // the mountain restaurant at Riffelberg
  if (here(-625)) { const z = -625, u = -(halfW(z) + 11); put(ZERM, 'berghus', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 4), 1.1); lantern(u + 6, z + 2, ground(u + 6, z) + 2.6, 4.2); }
  // larch woods, and snow-capped boulders at the edge of the rocky stretches
  { const id = zmPart(-z0 + 20).id, nl = { z_lerk: 5, z_findeln: 2, z_skog: 4, z_alp: 1 }[id] || 0;
    for (let k = 0; k < nl; k++) {
      const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, d = -z, u = side * (halfW(z) + 3.5 + Math.pow(R(), .8) * 20), name = 'lerk' + ((R() * 4) | 0), sc = .85 + R() * .5, ry = R() * 6;
      if ((side < 0 && zmOpen(d) > .2) || (side > 0 && d < ZM_RAIL && Math.abs(u) < halfW(z) + 13) || d > 1700 || nearJump(d, 20, 40)) continue;
      put(ZERM, name, u, z, ry, ground(u, z, .5) + .02, sc);
    }
    if (id === 'z_rygg' || id === 'z_stup' || id === 'z_sjo') for (let k = 0; k < 2; k++) {
      const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, u = side * (halfW(z) + 2.5 + R() * 7), nm = R() < .5 ? 'blokk0' : 'blokk1'; if (side < 0 && zmOpen(-z) > .6 && Math.abs(u) > halfW(z) + 6) continue;
      put(ZERM, nm, u, z, R() * 6, ground(u, z, 1) + .02, .9 + R() * .6);
    } }
  // the villages: chalets, granaries on stilts, dry-stone walls, and the chapel at Findeln
  for (let k = 0; k < 3; k++) {
    const z = z0 - 6 - k * 13, d = -z, kinds = ZM_ROWS[zmPart(d).id]; if (!kinds || d > 1990) continue;
    for (const side of [-1, 1]) {
      if (side < 0 && zmOpen(d) > .12) continue;
      const pick = kinds[((((index * 3 + k) * 2 + (side > 0 ? 3 : 0)) % 7) + 7) % 7]; if (!pick || nearJump(d, 12, 20)) continue;
      const hw = halfW(z), pyaw = pathYaw(z), ry = pyaw - side * Math.PI / 2 + (R() - .5) * .22, extra = side > 0 && d < ZM_RAIL + 20 ? 9 : 0;
      if (pick === 'wall') { const u = side * (hw + 2.4); put(FLOY, R() < .5 ? 'wallA' : 'wallB', u, z, pyaw, gY(u, z) - .1, 1, pathPitch(z)); continue; }
      const big = pick.startsWith('chalet'), u = side * (hw + (big ? 8.6 : 5.4) + extra + R() * 2.2);
      put(ZERM, pick, u, z + (R() - .5) * 2, ry, ground(u, z, big ? 4 : 1.6), big ? 1 : 1.2);
      if (!big) put(ZERM, 'stadel1', u + side * 4.6, z + 5, ry + .3, ground(u + side * 4.6, z + 5, 1.6), 1.1);
      lantern(side * (hw + 2.2), z, gY(side * (hw + 2.2), z) + 2.6, 2.4); put(ZERM, 'lykt', side * (hw + 2.2), z, 0, drawnY(side * (hw + 2.2), z) - .08);
    }
  }
  if (here(-1356)) { const z = -1356, u = -(halfW(z) + 9.5); put(ZERM, 'kapelle', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 4), 1.15); lantern(u + 3.6, z + 3, ground(u + 3.6, z) + 2.6, 3); }
  // strings of lights over the way in the villages, and the market
  for (const dz of [10, 30]) { const z = z0 - dz, d = -z, id = zmPart(d).id; if ((id === 'z_alp' || id === 'z_by' || id === 'z_marked') && d > 1030 && d < 1990 && !nearJump(d, 14, 30)) lights(z, -halfW(z) - 2.6, halfW(z) + 3.4, 7.2, 1.4); }
  for (let k = 0; k < 8; k++) {   // Julemarkedet: stalls on the right, a big tree beside the way and one beyond the finish
    const z = z0 - 2.5 - k * 5, d = -z; if (d < 1810 || d > 1960) continue;
    const n = index * 8 + k; if (((n % 4) + 4) % 4 !== 1) continue;
    const su = halfW(z) + 3.2; put(FLOY, n % 8 < 4 ? 'stallRed' : 'stallGreen', su, z, pathYaw(z) - Math.PI / 2, gY(su, z) - .06); lantern(halfW(z) + 2.4, z, gY(su, z) + 2.1, 3.2);
  }
  for (const [d, u, sc] of [[1904, 1, 1.05], [2064, 0, 1.3]]) if (here(-d)) { const z = -d, x = u ? u * (halfW(z) + 4.2) : 0; put(FLOY, 'xmas', x, z, 0, gY(x, z) - .2, sc); lantern(x, z, gY(x, z) + 6 * sc, 12); }
  // ---- fill (v2): no stretch is bare. Signs with lettering, wayside crosses and shrines, fences, hay racks and woodsheds, fountains, the overhead line of the rack railway, lift pylons with cabins and strings of lights between poles. Its own stream F: nothing here touches R().
  { let fs = (Math.abs(index * 7919 + runSalt * 13 + 5) % 2147483646) + 1; const F = () => (fs = (fs * 48271) % 2147483647, (fs - 1) / 2147483646); void F;
    const stand = (name, d, side, off, o = {}) => {
      const z = -d; if (!here(z) || nearJump(d, 14, 20) || (zmChute(d) > .05 && !o.chute)) return;
      const u = side * (halfW(z) + off), ry = pathYaw(z) - side * (o.turn ?? .35) + (o.add || 0);
      put(ZERM, name, u, z, ry, ground(u, z, o.r ?? .5) + .02, o.sc || 1);
    };
    for (const [name, d, side, off, o] of ZM_FILL) stand(name, d, side, off, o);
    if (here(-1090)) { const z = -1090, u = halfW(z) + 6.4; put(ZERM, 'halt', u, z, pathYaw(z), gY(u, z) + .04, 1, pathPitch(z)); lantern(u + 1.2, z + 3.4, gY(u, z) + 3.1, 3.4); lantern(u + 1.2, z - 3.4, gY(u, z) + 3.1, 3.4); }
    for (const [from, to, side, off] of ZM_FENCES) for (let z = -from - 1.6; z > -to; z -= 3.2) {   // picket fences along the lane edge
      const d = -z; if (!here(z) || zmChute(d) > .05 || nearJump(d, 12, 20) || (side < 0 && zmLake(d) > .1)) continue;
      const u = side * (halfW(z) + off); put(ZERM, 'stakitt', u, z, pathYaw(z), drawnY(u, z) - .04, 1, pathPitch(z));
    }
    for (const dz of ZM_STRINGS) if (here(-dz)) { const z = -dz, hw = halfW(z); if (nearJump(dz, 14, 30) || zmChute(dz) > .05) continue; put(ZERM, 'pale', -hw - 2.6, z, 0, ground(-hw - 2.6, z, .5)); put(ZERM, 'pale', hw + 3.4, z, 0, ground(hw + 3.4, z, .5)); lights(z, -hw - 2.6, hw + 3.4, 6.3, 1.3); }
    const poleAt = k => { const z = -zmPoleD(k), hw = halfW(z), u = hw + 8.6, y = ground(u, z, .5), yaw = pathYaw(z); return { z, u, y, yaw, w: new THREE.Vector3(cx(z) + u - 2.2 * Math.cos(yaw), y + 5.9, z + 2.2 * Math.sin(yaw)) }; };
    for (let k = 0; k < ZM_POLES; k++) if (here(-zmPoleD(k))) {   // rack railway: overhead-line poles every 36 m and the wire between them
      const a = poleAt(k); put(ZERM, 'kontakt', a.u, a.z, a.yaw, a.y);
      if (k + 1 < ZM_POLES) solid.push(cableGeo(a.w, poleAt(k + 1).w, .05, [.03, .03, .035]));
    }
    const liftLine = (mdOf, n, off, side, firstCab) => {
      const mastAt = k => { const z = -mdOf(k), hw = halfW(z), u = side * (hw + off), y = ground(u, z, 1.4), yaw = pathYaw(z); return { z, u, y, yaw }; };
      const top = (m, s) => new THREE.Vector3(cx(m.z) + m.u + s * 1.45 * Math.cos(m.yaw), m.y + 10.35, m.z - s * 1.45 * Math.sin(m.yaw));
      for (let k = 0; k < n; k++) if (here(-mdOf(k))) {
        const m = mastAt(k); put(ZERM, 'mast', m.u, m.z, m.yaw, m.y + .05);
        if (k + 1 < n) {
          const m2 = mastAt(k + 1);
          for (const s of [-1, 1]) {
            const a = top(m, s), b = top(m2, s), pts = [0, 1, 2, 3].map(i => { const t = i / 3, p = a.clone().lerp(b, t); p.y -= 4 * t * (1 - t) * 1.3; return p; });
            for (let i = 0; i < 3; i++) solid.push(cableGeo(pts[i], pts[i + 1], .07, [.03, .03, .035]));
            if ((k + (s > 0 ? 0 : 1) + firstCab) % 2 === 0) { const c = a.clone().lerp(b, .5); c.y -= 1.3; put(ZERM, 'gondel', c.x - cx(c.z), c.z, m.yaw, c.y, 1); }
          }
        }
      }
    };
    liftLine(zmMastD, ZM_MASTS, 17, 1, 0); liftLine(zmMastL, ZM_MASTS_L, 27, -1, 1);
    for (const dz of ZM_CROSS) if (here(-dz)) {   // a cable across the way, high up
      const z = -dz, hw = halfW(z); if (nearJump(dz, 16, 34) || zmChute(dz) > .05) continue;
      const T = gY(0, z) + 11.5, yaw = pathYaw(z) + Math.PI / 2, ends = [-1, 1].map(s => { const u = s * (hw + (s < 0 ? 3.6 : 9.5)), yb = ground(u, z, 1.4), sc = Math.max(.8, (T - yb) / 10.4); put(ZERM, 'mast', u, z, yaw, yb + .05 * sc, sc); return { u, yb, sc }; });
      for (const s of [-1, 1]) {
        const pt = e => new THREE.Vector3(cx(z) + e.u + s * 1.45 * e.sc * Math.cos(yaw), e.yb + 10.35 * e.sc, z - s * 1.45 * e.sc * Math.sin(yaw)), a = pt(ends[0]), b = pt(ends[1]);
        const pts = [0, 1, 2, 3, 4].map(i => { const t = i / 4, p = a.clone().lerp(b, t); p.y -= 4 * t * (1 - t) * 1.2; return p; });
        for (let i = 0; i < 4; i++) solid.push(cableGeo(pts[i], pts[i + 1], .07, [.03, .03, .035]));
        if (s > 0) { const c = pts[2]; put(ZERM, 'gondel', c.x - cx(c.z), c.z, pathYaw(z), c.y - .05, 1); }
      }
    }
    { const z = z0 - 20 - ((index * 7) % 5), d = -z;   // a lantern post about every 40 m up where there are no houses
      if (d > 100 && d < ZM_RAIL && !nearJump(d, 12, 20) && zmChute(d) < .05) { const side = index % 3 === 2 ? 1 : -1, u = side * (halfW(z) + (side > 0 ? 2.6 : 2.4)), y = drawnY(u, z); put(ZERM, 'lykt', u, z, 0, y - .08); lantern(u, z, y + 2.7, 2.4); } }
  }
  if (RACE && index === RACE_LEN / CH && HOPP && HOPP.portal) { const g = HOPP.portal.clone(), z = -RACE_LEN; xf(g, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); solid.push(g); if (HOPP.portalWin) { const w = HOPP.portalWin.clone(); xf(w, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); windows.push(w); } }
  const mesh = (list, mat, shadow) => { if (!list.length) return; const m = new THREE.Mesh(merge(list), mat); m.userData.own = true; m.receiveShadow = true; m.castShadow = !!shadow; chunk.group.add(m); list.forEach(g => g.dispose()); };
  mesh(solid, vcMat, true); mesh(ramps, hoppSideMat); mesh(windows, flWinMat);
}
/* the view: the Matterhorn straight ahead on the left at the start, drifting round to the left; ranges of snow behind and a wooded ridge in
   front, all fading into the mist, and the rack train gliding down beside you from the top */
let zmFar = null, zmTrain = null, zmTrainD = 40, zmAngle = null, zmHorn = null; const _zmDir = new THREE.Vector3();
function updateZermattFar(dt) {
  const show = LV.id === 'zermatt' && !PICK && !!ZERM;
  if (!show) { if (zmFar) { zmFar.visible = false; zmTrain.visible = false; } zmTrainD = 40; alpineHide('zermatt'); return; }
  if (!zmFar) {
    zmFar = new THREE.Group();
    const mist = new THREE.Color(0x8f9fcc);
    const ridge = (z, base, amp, seed, crest, firs) => {
      let k = seed; const rn = () => (k = (k * 16807) % 2147483647, (k - 1) / 2147483646);
      const N = firs ? 300 : 140, pos = [], col = [], idx = [], top = new THREE.Color(crest);
      for (let i = 0; i <= N; i++) {
        const x = -900 + 1800 * i / N;
        const y = base + amp * (.55 * Math.sin(x * .0071 + seed) + .3 * Math.sin(x * .017 + seed * 2.7) + .15 * Math.sin(x * .043 + seed * 4)) + (firs && i % 2 ? .4 + rn() * 1.1 : 0);
        for (const [yy, c] of [[y, top], [y - 30, top.clone().lerp(mist, .6)], [-520, mist]]) { pos.push(x, yy, 0); col.push(c.r, c.g, c.b); }
      }
      for (let i = 0; i < N; i++) for (let r = 0; r < 2; r++) { const a = i * 3 + r, b = a + 1, d = a + 3, e = d + 1; idx.push(a, b, d, b, e, d); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide })); m.position.z = z; zmFar.add(m);
    };
    ridge(-430, 56, 60, 5, 0xe4cadb, false);   // the far snow ranges, lit rose
    ridge(-320, 30, 38, 9, 0xaab2e0, false);   // the next range, in blue shade
    zmHorn = new THREE.Mesh(ZERM.horn, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false })); zmHorn.scale.setScalar(5.6); zmHorn.position.set(-55, -20, -170); zmFar.add(zmHorn);
    ridge(-150, 2, 14, 23, 0x4a5a94, true);    // a wooded ridge nearest to you
    const pos = [], col = []; let q = 53; const rr = () => (q = (q * 16807) % 2147483647, (q - 1) / 2147483646);
    for (let i = 0; i < 90; i++) { const cl = [-190, -96, -12, 74, 168][i % 5], w = .45 + rr() * .6; pos.push(cl + (rr() - .5) * 52, -9 + Math.pow(rr(), 2) * 8, -60); col.push(2.2 * w, 1.5 * w, .7 * w); }   // a few windows far off in the valley
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); pg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    zmFar.add(new THREE.Points(pg, new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, fog: false })));
    zmFar.traverse(o => { o.frustumCulled = false; }); scene.add(zmFar);
    zmTrain = new THREE.Group(); const body = new THREE.Mesh(ZERM.tog, vcMat); body.castShadow = true; zmTrain.add(body, new THREE.Mesh(ZERM.togWin, flWinMat)); scene.add(zmTrain);
  }
  skyline.visible = false;
  const d = Math.max(0, -P.z), p = clamp(d / 2000, 0, 1);
  const alp = alpineUpdate('zermatt', p, zmAngle === null ? -.14 : zmAngle); zmFar.visible = !alp;   // the baked alpine rings replace the old ridges and the cone once they are loaded
  camera.getWorldDirection(_zmDir);   // steep drop or flat stretch: the mountain follows your eyes, gently
  const want = clamp(Math.asin(clamp(_zmDir.y, -1, 1)) + .14, -.4, -.08); zmAngle = zmAngle === null || state !== 'play' ? want : damp(zmAngle, want, 2.2, dt);
  zmFar.position.set(camera.position.x * .92, camera.position.y + Math.tan(zmAngle) * 260, camera.position.z - 260);
  zmFar.rotation.x = .015;
  const halfH = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);   // a phone held upright sees little to the side: keep the mountain in view
  zmHorn.position.x = -Math.tan(lerp(Math.min(.1, halfH * .4), Math.min(.34, halfH * .62), p)) * 430;   // ahead on the left at first, then more and more to the left
  zmTrain.visible = d < ZM_RAIL + 20;
  if (state === 'play') zmTrainD = Math.min(ZM_RAIL - 25, zmTrainD + dt * 16); else zmTrainD = 46;
  const z = -zmTrainD, u = halfW(z) + 6.4;
  zmTrain.position.set(cx(z) + u, gY(u, z) + .45, z); zmTrain.rotation.set(pathPitch(z), pathYaw(z), 0, 'YXZ');
}
/* ---- Dolomittene – Tre Cime: the models (tools/blender/dolomittene.py -> models/dolomittene.js, loaded the first time the course is ridden),
   what stands along the way (own random stream: no other course is touched) and the view: the three towers in the evening light ---- */
let DOL = null, dlAsked = null;
function loadDolomittene() {
  if (DOL) return Promise.resolve();
  return dlAsked || (dlAsked = loadScript('models/dolomittene.js').then(() => {
    DOL = new Proxy({}, { get: (c, k) => c[k] || (window.DOLOMITT_PACK && window.DOLOMITT_PACK[k] ? (c[k] = packedGeo(window.DOLOMITT_PACK[k])) : null) });
  }).catch(e => { dlAsked = null; console.warn('[dolomittene] the models would not load', e); }));
}
function dolomitteneChunk(chunk, index, z0, fairy, fcol) {
  if (!DOL) return;
  let s = (Math.abs(index * 7919 + runSalt * 13) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);   // its own stream
  const solid = [], windows = [], ramps = [];
  const here = z => z <= z0 && z > z0 - CH;
  const ground = (u, z, r = 2.6) => Math.min(drawnY(u, z), drawnY(u - r, z), drawnY(u + r, z), drawnY(u, z - r), drawnY(u, z + r)) - .12;
  const put = (name, u, z, ry, y, sc = 1, pitch = 0) => {
    const g = DOL[name]; if (!g) return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(cx(z) + u, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, ry, 0, 'YXZ')), new THREE.Vector3(sc, sc, sc));
    const G = g.clone().applyMatrix4(M); solid.push(G); const w = DOL[name + 'Win']; if (w) windows.push(w.clone().applyMatrix4(M)); return G;
  };
  const lantern = (u, z, y, sc = 2.2) => { const g = new THREE.Sprite(lampGlowMat); g.position.set(cx(z) + u, y, z); g.scale.setScalar(sc); chunk.group.add(g); };
  const lights = (z, a, b, top, sag, n = 34) => {   // a string of lights across the way
    for (let i = 0; i <= n; i++) { const t = i / n, u = a + (b - a) * t, y = gY(0, z) + top - sag * (1 - (2 * t - 1) ** 2); fairy.push(cx(z) + u, y, z); const c = FAIRY[i % 2 ? 1 : 0]; fcol.push(1.9, 1.35 + (i % 3) * .08, .55 + c.b * .1); }
  };
  for (const j of DL_JUMPS) {   // big kickers and a soft hump of snow to jump from
    const zc = -(j.d - j.L / 2); if (!here(zc)) continue;
    const u = freeLine(zc), W = j.big ? 8.2 : 7.4;
    chunk.ramps.push(j.big ? { z: zc, u, w: W, L: j.L, H: j.H, big: true } : { z: zc, u, w: W, L: j.L, H: j.H, soft: true });
    ramps.push(hoppRampGeo(u, zc, W, j.L, j.H, !j.big));
    for (const sd of [-1, 1]) { const f = flagProto.clone(), fu = u + sd * (W / 2 + 1.8); xf(f, cx(zc) + fu, gY(fu, zc), zc, 0, 0, 0, 1.3); chunk.group.add(new THREE.Mesh(f, vcMat)); }
  }
  // a signpost or a cairn beside the way now and then
  { const z = z0 - 14, d = -z, side = index % 2 ? 1 : -1; if (d > 60 && d < 1900 && !nearJump(d, 10, 20) && dlChute(d) < .05) { const u = side * (halfW(z) + 2.2); put(index % 3 === 0 ? 'skilt' : 'varde', u, z, R() * 6, ground(u, z, .5) + .05, 1.1); } }
  // the summit cross on the pass, and Rifugio Locatelli on the left
  if (here(-60)) { const z = -60, u = -(halfW(z) + 10); put('kors', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 1.2), 1.2); }
  if (here(-110)) { const z = -110, u = -(halfW(z) + 17); put('rifugio2', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 5), 1.2); lantern(u + 7, z + 3, ground(u + 7, z) + 2.8, 5); }
  if (here(-262)) { const z = -262, u = halfW(z) + 9; put('kapell', u, z, pathYaw(z) - Math.PI / 2, ground(u, z, 3), 1.15); lantern(u - 3.4, z + 3, ground(u - 3.4, z) + 2.4, 3); }
  // rock walls on both sides of the narrow passes: closed blocks side by side, taller where it is narrowest
  for (let k = 0; k < 6; k++) {
    const z = z0 - 3 - k * 6.7, d = -z, kk = dlChute(d); if (kk < .35) continue;
    for (const side of [-1, 1]) { const u = side * (halfW(z) + 1.5 + R() * .7); const G = put('vegg' + (((index + k + (side > 0 ? 1 : 0)) % 3 + 3) % 3), u, z, pathYaw(z) + (R() - .5) * .5, ground(u, z, 1) - .2, (1 + R() * .4) * (.7 + .3 * kk));
        if (G) { const pa = G.attributes.position; let over = 0;   // the walls lean: whatever of them stands above the run must stay outside its edge, or you ride under an overhang
          for (let i = 0; i < pa.count; i++) { const vz = pa.getZ(i); if (pa.getY(i) > gY(0, vz) - .5) over = Math.max(over, halfW(vz) + .6 - side * (pa.getX(i) - cx(vz))); }
          if (over > 0) G.translate(side * over, 0, 0); } }
  }
  // the rock gate in Forcella Col di Mezzo (solid pillars; the way runs between them)
  if (here(-1139)) { const z = -1139; put('bue', 0, z, pathYaw(z), gY(0, z) - .6, 1.6); for (const sd of [-1, 1]) chunk.colliders.push({ z, u: sd * 6.6, r: 3.0, hgt: 12, kind: 'stein' }); lantern(0, z, gY(0, z) + 6.2, 6); }
  // dwarf pines and a few blocks at the edge
  { const id = dlPart(-z0 + 20).id, nl = { d_locatelli: 3, d_skred: 4, d_plato: 5, d_stein: 5, d_opp: 4, d_hytte: 2, d_col: 2 }[id] || 0;
    for (let k = 0; k < nl; k++) {
      const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, d = -z, u = side * (halfW(z) + 3.5 + Math.pow(R(), .8) * 18), name = 'furu' + ((R() * 3) | 0), sc = .85 + R() * .6, ry = R() * 6;
      if ((side < 0 && dlOpen(d) > .2) || dlChute(d) > .05 || d > 1890 || nearJump(d, 20, 40)) continue;
      put(name, u, z, ry, ground(u, z, .9) + .02, sc);
    }
    if (id === 'd_nord' || id === 'd_col' || id === 'd_skred' || id === 'd_stein') for (let k = 0; k < 2; k++) {
      const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, u = side * (halfW(z) + 2.5 + R() * 7), nm = R() < .5 ? 'blokk0' : 'blokk1'; if (dlChute(-z) > .05 || (side < 0 && dlOpen(-z) > .6 && Math.abs(u) > halfW(z) + 6)) continue;
      put(nm, u, z, R() * 6, ground(u, z, 1) + .02, .9 + R() * .6);
    } }
  // Rifugio Auronzo: huts on both sides, lanterns, and strings of lights over the way to the finish
  if (here(-1895)) { const z = -1895, u = -(halfW(z) + 12); put('rifugio1', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 5), 1.3); lantern(u + 7, z + 3, ground(u + 7, z) + 3, 6); }
  if (here(-1965)) { const z = -1965, u = halfW(z) + 11; put('rifugio2', u, z, pathYaw(z) - Math.PI / 2, ground(u, z, 5), 1.2); lantern(u - 6, z + 3, ground(u - 6, z) + 2.8, 5); }
  for (let k = 0; k < 6; k++) { const z = z0 - 3 - k * 6.7, d = -z; if (d > 1830 && d < 1990) { const u = -halfW(z) - 1.6; if (((index * 6 + k) % 2 + 2) % 2 === 0) lantern(u, z, gY(u, z) + 2.6, 2.6); } }
  for (const dz of [10, 30]) { const z = z0 - dz, d = -z; if (d > 1840 && d < 1990 && !nearJump(d, 14, 30)) lights(z, -halfW(z) - 2.6, halfW(z) + 3.4, 7.2, 1.4); }
  if (RACE && index === RACE_LEN / CH && HOPP && HOPP.portal) { const g = HOPP.portal.clone(), z = -RACE_LEN; xf(g, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); solid.push(g); if (HOPP.portalWin) { const w = HOPP.portalWin.clone(); xf(w, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); windows.push(w); } }
  const mesh = (list, mat, shadow) => { if (!list.length) return; const m = new THREE.Mesh(merge(list), mat); m.userData.own = true; m.receiveShadow = true; m.castShadow = !!shadow; chunk.group.add(m); list.forEach(g => g.dispose()); };
  mesh(solid, vcMat, true); mesh(ramps, hoppSideMat); mesh(windows, flWinMat);
}
/* the view: Tre Cime ahead on the left in the last light, a far massif and pink ranges behind, all fading into the haze */
let dlFar = null, dlTre = null, dlAngle = null; const _dlDir = new THREE.Vector3();
function updateDolomitteneFar(dt) {
  const show = LV.id === 'dolomittene' && !PICK && !!DOL;
  if (!show) { if (dlFar) dlFar.visible = false; alpineHide('dolomittene'); return; }
  if (!dlFar) {
    dlFar = new THREE.Group();
    const mist = new THREE.Color(0xc79aa8);
    const ridge = (z, base, amp, seed, crest) => {   // a jagged range: sharp peaks, deep notches
      let k = seed; const rn = () => (k = (k * 16807) % 2147483647, (k - 1) / 2147483646);
      const N = 160, pos = [], col = [], idx = [], top = new THREE.Color(crest);
      for (let i = 0; i <= N; i++) {
        const x = -900 + 1800 * i / N, sp = (a, p) => 1 - Math.pow(Math.abs(Math.sin(a)), p);
        const y = base + amp * (.5 * sp(x * .0065 + seed, .7) + .3 * sp(x * .016 + seed * 2.7, .8) + .2 * sp(x * .041 + seed * 4, .9)) + rn() * 1.2;
        for (const [yy, c] of [[y, top], [y - 34, top.clone().lerp(mist, .6)], [-520, mist]]) { pos.push(x, yy, 0); col.push(c.r, c.g, c.b); }
      }
      for (let i = 0; i < N; i++) for (let r = 0; r < 2; r++) { const a = i * 3 + r, b = a + 1, d = a + 3, e = d + 1; idx.push(a, b, d, b, e, d); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide })); m.position.z = z; dlFar.add(m);
    };
    ridge(-440, 62, 84, 5, 0xf6c9b8);   // the far ranges, lit pink and gold
    const mas = new THREE.Mesh(DOL.massif, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false })); mas.scale.setScalar(5); mas.position.set(330, -30, -470); dlFar.add(mas);
    ridge(-330, 30, 52, 9, 0xc99ab8);   // the next range, in violet shade
    dlTre = new THREE.Mesh(DOL.tre, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false })); dlTre.position.set(-70, -22, -190); dlFar.add(dlTre);
    ridge(-150, 2, 16, 23, 0x4a3b6c);   // a low dark ridge nearest to you
    dlFar.traverse(o => { o.frustumCulled = false; }); scene.add(dlFar);
  }
  skyline.visible = false;
  const d = Math.max(0, -P.z), p = clamp(d / 2000, 0, 1);
  camera.getWorldDirection(_dlDir);
  const want = clamp(Math.asin(clamp(_dlDir.y, -1, 1)) + .14, -.4, -.08); dlAngle = dlAngle === null || state !== 'play' ? want : damp(dlAngle, want, 2.2, dt);
  dlFar.position.set(camera.position.x * .92, camera.position.y + Math.tan(dlAngle) * 260, camera.position.z - 260);
  dlFar.rotation.x = .015;
  const halfH = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);   // a phone held upright sees little to the side: shrink the towers and keep them in view
  dlTre.scale.setScalar(4.4 * clamp(camera.aspect / 1.1, .5, 1));
  dlTre.position.x = -Math.tan(lerp(Math.min(.16, halfH * .62), Math.min(.4, halfH * .82), p)) * 430;
  dlFar.visible = !alpineUpdate('dolomittene', p, dlAngle);   // the baked rings with Tre Cime replace the painted ranges once loaded
}
/* ---- Niseko – Yotei: the models (tools/blender/niseko.py -> models/niseko.js, loaded the first time the course is ridden),
   what stands along the run (own random stream: no other course is touched) and the view: Mt. Yotei straight ahead, the gondola cabins and the onsen steam ---- */
let NISE = null, niAsked = null;
function loadNiseko() {
  if (NISE) return Promise.resolve();
  return niAsked || (niAsked = loadScript('models/niseko.js').then(() => {
    NISE = new Proxy({}, { get: (c, k) => c[k] || (window.NISEKO_PACK && window.NISEKO_PACK[k] ? (c[k] = packedGeo(window.NISEKO_PACK[k])) : null) });
  }).catch(e => { niAsked = null; console.warn('[niseko] the models would not load', e); }));
}
const niGlowMat = new THREE.SpriteMaterial({ map: glowTex, color: 0xff9650, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });   // paper lanterns glow redder than the lamps
const NI_ROWS = {   // what stands beside the way, by stretch: seven slots that repeat
  n_hirafu: [null, null, 'chochin', null, 'toro', null, null], n_green: ['lodge3', null, 'chochin', 'kura', null, 'toro', null],
  n_birk1: ['chochin', null, null, 'toro', null, 'chochin', null], n_birk2: [null, 'chochin', null, 'kura', null, 'chochin', null],
  n_konayuki: ['chochin', null, 'lodge3', null, 'toro', null, 'chochin'], n_pudder: ['lodge1', null, 'chochin', null, 'kura', null, 'toro'],
  n_boyoso: ['lodge2', 'kura', 'toro', 'lodge3', null, 'chochin', 'lodge1'], n_kogen: ['lodge3', 'chochin', 'lodge1', null, 'toro', 'kura', 'lodge2'],
  n_kogen2: ['lodge1', 'lodge4', 'kura', 'lodge2', 'toro', 'lodge3', 'chochin'], n_boyo: ['lodge4', 'lodge2', 'lodge1', 'lodge3', 'lodge4', 'kura', 'lodge2'] };
function nisekoChunk(chunk, index, z0, fairy, fcol) {
  if (!NISE) return;
  let s = (Math.abs(index * 7919 + runSalt * 13) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);   // its own stream
  const solid = [], windows = [], ramps = [];
  const here = z => z <= z0 && z > z0 - CH;
  const ground = (u, z, r = 2.6) => Math.min(drawnY(u, z), drawnY(u - r, z), drawnY(u + r, z), drawnY(u, z - r), drawnY(u, z + r)) - .12;
  const put = (pack, name, u, z, ry, y, sc = 1, pitch = 0) => {
    const g = pack && pack[name]; if (!g) return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(cx(z) + u, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, ry, 0, 'YXZ')), new THREE.Vector3(sc, sc, sc));
    solid.push(g.clone().applyMatrix4(M)); const w = pack[name + 'Win']; if (w) windows.push(w.clone().applyMatrix4(M));
  };
  const lantern = (u, z, y, sc = 2.2) => { const g = new THREE.Sprite(niGlowMat); g.position.set(cx(z) + u, y, z); g.scale.setScalar(sc); chunk.group.add(g); };
  const lights = (z, a, b, top, sag, n = 34) => {   // a string of lights across the way: warm paper-lantern orange and white
    for (let i = 0; i <= n; i++) { const t = i / n, u = a + (b - a) * t, y = gY(0, z) + top - sag * (1 - (2 * t - 1) ** 2); fairy.push(cx(z) + u, y, z); fcol.push(i % 3 === 1 ? 1.9 : 1.9, i % 3 === 1 ? 1.7 : 1.25, i % 3 === 1 ? 1.2 : .5); }
  };
  for (const j of NI_JUMPS) {   // kickers: big ones with a long hang, and soft humps
    const zc = -(j.d - j.L / 2); if (!here(zc)) continue;
    const u = freeLine(zc), W = j.big ? 8.2 : 7.4;
    chunk.ramps.push(j.big ? { z: zc, u, w: W, L: j.L, H: j.H, big: true } : { z: zc, u, w: W, L: j.L, H: j.H, soft: true });
    ramps.push(hoppRampGeo(u, zc, W, j.L, j.H, !j.big));
    for (const sd of [-1, 1]) { const f = flagProto.clone(), fu = u + sd * (W / 2 + 2.2); xf(f, cx(zc) + fu, gY(fu, zc), zc, 0, 0, 0, 1.3); chunk.group.add(new THREE.Mesh(f, vcMat)); }
  }
  // a marker post every 40 m on alternate sides: the line of the run
  { const z = z0 - 14, d = -z, side = index % 2 ? 1 : -1; if (d > 60 && d < 1990) { const u = side * (halfW(z) + 1.9); put(NISE, 'stolpe', u, z, R() * 6, ground(u, z, .4) + .05, 1.15); } }
  // signature 1: the start terrace: the gondola top station on the left, a lantern gate over the way, stone lanterns, and Mt. Yotei straight ahead
  if (here(-NI_TOP)) { const z = -NI_TOP, u = -(halfW(z) + 17); put(NISE, 'stasjon', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 6), 1.12); lantern(u + 8, z + 3, ground(u + 8, z) + 3.6, 7); }
  if (here(-135)) { const z = -135, hw = halfW(z), sc = (hw + 3.6) / 12; put(NISE, 'gate', 0, z, pathYaw(z), gY(0, z) - .1, sc); for (const sd of [-1, 1]) { put(NISE, 'toro', sd * (hw + 5.5), z, 0, ground(sd * (hw + 5.5), z, .8), 1.5); lantern(sd * (hw + 5.5), z, ground(sd * (hw + 5.5), z) + 2.2, 4); } }
  // signature 2: the white birch forest, 400-1200 m: slim trunks close to the way, deep powder, and a string of lanterns over the run now and then
  { const k = NI_FOREST(-z0 + 20); if (k > .02) for (let n = 0; n < 9; n++) {
      const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, u = side * (halfW(z) + 2.8 + R() * R() * 24), kind = ((R() * 3) | 0), sc = .95 + R() * .5; if (R() > k) continue;
      if (side < 0 && Math.abs(u) > halfW(z) + 12 && Math.abs(u) < halfW(z) + 22 && NI_MASTS.some(dm => Math.abs(dm + z) < 3.5)) continue;   // keep the gondola pylons clear
      put(NISE, 'birk' + kind, u, z, R() * 6, ground(u, z, .5) + .05, sc);
    } }
  // Boyoso: the mountain restaurant on the left of the run (OSM), a stone lantern, and the way lit up
  if (here(-NI_BOYOSO)) { const z = -NI_BOYOSO, u = -(halfW(z) + 12); put(NISE, 'lodge4', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 6), 1.1); lantern(u + 7, z + 3, ground(u + 7, z) + 3.2, 6); put(NISE, 'toro', u + 8, z + 6, 0, ground(u + 8, z + 6, .8), 1.4); }
  // signature 3: the onsen on the left: a timber bathhouse, a pool of rocks with a lit surface, a bamboo fence, steam rising (the steam is drawn in updateNisekoFar)
  if (here(-NI_ONSEN)) { const z = -NI_ONSEN, u = -(halfW(z) + 11); put(NISE, 'onsen', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 5), 1.25); lantern(u + 6, z + 4, ground(u + 6, z) + 2.8, 6); }
  for (const dm of NI_MASTS) if (here(-dm)) { const z = -dm, u = -(halfW(z) + 17); put(NISE, 'mast', u, z, pathYaw(z), ground(u, z, 1.5) + .1, 1); }
  if (here(-NI_END)) { const z = -NI_END, u = -(halfW(z) + 17); put(NISE, 'stasjon', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 6), 1.12); lantern(u + 8, z + 3, ground(u + 8, z) + 3.6, 7); }
  // lodges, shops, stone lanterns and lantern posts, by stretch
  for (let k = 0; k < 3; k++) {
    const z = z0 - 6 - k * 13, d = -z, kinds = NI_ROWS[niPart(d).id]; if (!kinds || d > 1990 || d < 20) continue;
    for (const side of [-1, 1]) {
      const pick = kinds[((((index * 3 + k) * 2 + (side > 0 ? 3 : 0)) % 7) + 7) % 7]; if (!pick || nearJump(d, 12, 20)) continue;
      if (Math.abs(d - 135) < 12) continue;                                                      // the gate stands here
      if (side < 0 && (Math.abs(d - NI_BOYOSO) < 34 || Math.abs(d - NI_ONSEN) < 32 || Math.abs(d - NI_TOP) < 28 || Math.abs(d - NI_END) < 28) && pick !== 'chochin') continue;   // the restaurant, the onsen and the stations stand there
      const hw = halfW(z), pyaw = pathYaw(z), ry = pyaw - side * Math.PI / 2 + (R() - .5) * .22;
      if (pick === 'chochin') { const u = side * (hw + 2.1); put(NISE, 'chochin', u, z, side < 0 ? pyaw : pyaw + Math.PI, ground(u, z, .5) + .02, 1.05); lantern(u - side * .62, z, ground(u, z, .5) + 3.05, 3.4); continue; }
      if (pick === 'toro') { const u = side * (hw + 2.2); put(NISE, 'toro', u, z, R() * 6, ground(u, z, .8), 1.2); lantern(u, z, ground(u, z, .8) + 1.6, 2.4); continue; }
      const big = pick.startsWith('lodge'), u = side * (hw + (big ? 10.4 : 7.2) + R() * 2.2);
      put(NISE, pick, u, z + (R() - .5) * 2, ry, ground(u, z, big ? 5 : 3), 1);
      lantern(side * (hw + 2.4), z, gY(side * (hw + 2.4), z) + 2.6, 2.6);
    }
  }
  // strings of lights over the way: at the gate, through the birch forest now and then, at Boyoso, at the onsen and in the village
  for (const dz of [10, 30]) { const z = z0 - dz, d = -z, forest = NI_FOREST(d) > .9 && ((Math.floor(d / 40) % 3) === 1);
    if (((d > 100 && d < 175) || forest || (d > 1165 && d < 1240) || (d > 1450 && d < 1530) || (d > 1760 && d < 1990)) && !nearJump(d, 14, 30)) lights(z, -halfW(z) - 2.6, halfW(z) + 3.4, 7.2, 1.4); }
  for (let k = 0; k < 8; k++) {   // the market: stalls on the right near the finish, a big tree beside the way and one beyond the line
    const z = z0 - 2.5 - k * 5, d = -z; if (d < 1830 || d > 1960) continue;
    const n = index * 8 + k; if (((n % 4) + 4) % 4 !== 1) continue;
    const su = halfW(z) + 3.2; put(FLOY, n % 8 < 4 ? 'stallRed' : 'stallGreen', su, z, pathYaw(z) - Math.PI / 2, gY(su, z) - .06); lantern(halfW(z) + 2.4, z, gY(su, z) + 2.1, 3.2);
  }
  for (const [d, u, sc] of [[1930, 1, 1.05], [2064, 0, 1.3]]) if (here(-d)) { const z = -d, x = u ? u * (halfW(z) + 4.2) : 0; put(FLOY, 'xmas', x, z, 0, gY(x, z) - .2, sc); lantern(x, z, gY(x, z) + 6 * sc, 12); }
  if (RACE && index === RACE_LEN / CH && HOPP && HOPP.portal) { const g = HOPP.portal.clone(), z = -RACE_LEN; xf(g, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); solid.push(g); if (HOPP.portalWin) { const w = HOPP.portalWin.clone(); xf(w, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); windows.push(w); } }
  const mesh = (list, mat, shadow) => { if (!list.length) return; const m = new THREE.Mesh(merge(list), mat); m.userData.own = true; m.receiveShadow = true; m.castShadow = !!shadow; chunk.group.add(m); list.forEach(g => g.dispose()); };
  mesh(solid, vcMat, true); mesh(ramps, hoppSideMat); mesh(windows, flWinMat);
}
/* the view: Mt. Yotei straight ahead, a wooded ridge in front, the valley lights far below; the gondola cabins glide down the cable beside the run; steam rises from the onsen */
let niFar = null, niYotei = null, niAngle = null, niCable = null, niCabins = [], niCabinT = 0, niCabinPts = null, niSteam = null, niSteamT = 0; const _niDir = new THREE.Vector3();
function niCablePoints() {   // the cable: station, pylon head to pylon head with a little sag, station
  const side = dm => { const z = -dm, u = -(halfW(z) + 17); return [z, u]; };
  const heads = NI_MASTS.map(dm => { const [z, u] = side(dm); return new THREE.Vector3(cx(z) + u, gY(u, z) + 14.4, z); });
  { const [z, u] = side(NI_TOP); heads.unshift(new THREE.Vector3(cx(z) + u + 2, gY(u, z) + 4.6, z + 7)); }
  { const [z, u] = side(NI_END); heads.push(new THREE.Vector3(cx(z) + u + 2, gY(u, z) + 4.6, z - 7)); }
  const pts = [];
  for (let i = 0; i < heads.length - 1; i++) for (let k = 0; k < 8; k++) { const t = k / 8, p = heads[i].clone().lerp(heads[i + 1], t); p.y -= 2.4 * 4 * t * (1 - t); pts.push(p); }
  pts.push(heads[heads.length - 1]); return pts;
}
function updateNisekoFar(dt) {
  const show = LV.id === 'niseko' && !PICK && !!NISE;
  if (!show) { if (niFar) { niFar.visible = false; niCable.visible = false; niCabins.forEach(c => c.visible = false); niSteam.forEach(sp => sp.visible = false); } alpineHide('niseko'); return; }
  if (!niFar) {
    niFar = new THREE.Group();
    const mist = new THREE.Color(0x8f9fd8);
    const ridge = (z, base, amp, seed, crest, firs) => {
      let k = seed; const rn = () => (k = (k * 16807) % 2147483647, (k - 1) / 2147483646);
      const N = firs ? 300 : 140, pos = [], col = [], idx = [], top = new THREE.Color(crest);
      for (let i = 0; i <= N; i++) {
        const x = -900 + 1800 * i / N;
        const y = base + amp * (.55 * Math.sin(x * .0071 + seed) + .3 * Math.sin(x * .017 + seed * 2.7) + .15 * Math.sin(x * .043 + seed * 4)) + (firs && i % 2 ? .4 + rn() * 1.1 : 0);
        for (const [yy, c] of [[y, top], [y - 30, top.clone().lerp(mist, .6)], [-520, mist]]) { pos.push(x, yy, 0); col.push(c.r, c.g, c.b); }
      }
      for (let i = 0; i < N; i++) for (let r = 0; r < 2; r++) { const a = i * 3 + r, b = a + 1, d = a + 3, e = d + 1; idx.push(a, b, d, b, e, d); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide })); m.position.z = z; niFar.add(m);
    };
    ridge(-420, 22, 34, 5, 0xd2c4ee, false);   // the far hills of the Niseko range, lit lilac
    niYotei = new THREE.Mesh(NISE.yotei, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false })); niYotei.scale.setScalar(4.8); niYotei.position.set(0, -34, -215); niFar.add(niYotei);
    ridge(-150, 0, 12, 29, 0x2c3768, true);    // a wooded ridge nearest to you
    const pos = [], col = []; let q = 61; const rr = () => (q = (q * 16807) % 2147483647, (q - 1) / 2147483646);
    for (let i = 0; i < 110; i++) { const cl = [-200, -110, -20, 70, 170][i % 5], w = .45 + rr() * .6; pos.push(cl + (rr() - .5) * 56, -9 + Math.pow(rr(), 2) * 8, -60); col.push(2.2 * w, 1.5 * w, .7 * w); }   // the lights of the valley far below
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); pg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    niFar.add(new THREE.Points(pg, new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, fog: false })));
    niFar.traverse(o => { o.frustumCulled = false; }); scene.add(niFar);
    niCabinPts = niCablePoints();   // the cable: two thin crossed ribbons, so it shows from every side
    { const pos_ = [], idx_ = []; let n = 0; for (let i = 0; i < niCabinPts.length - 1; i++) { const a = niCabinPts[i], b = niCabinPts[i + 1];
        for (const [dx, dy] of [[.09, 0], [0, .09]]) { pos_.push(a.x - dx, a.y - dy, a.z, a.x + dx, a.y + dy, a.z, b.x + dx, b.y + dy, b.z, b.x - dx, b.y - dy, b.z); idx_.push(n, n + 1, n + 2, n, n + 2, n + 3); n += 4; } }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos_, 3)); g.setIndex(idx_);
      niCable = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x2a2e36, side: THREE.DoubleSide })); niCable.frustumCulled = false; scene.add(niCable); }
    for (let i = 0; i < 6; i++) { const c = new THREE.Group(); c.add(new THREE.Mesh(NISE.gondel, vcMat), new THREE.Mesh(NISE.gondelWin, flWinMat)); c.scale.setScalar(1.25); scene.add(c); niCabins.push(c); }
    const cv = document.createElement('canvas'); cv.width = cv.height = 64; const cc = cv.getContext('2d'), gr = cc.createRadialGradient(32, 32, 2, 32, 32, 31);   // a soft puff for the steam
    gr.addColorStop(0, 'rgba(255,255,255,.9)'); gr.addColorStop(.5, 'rgba(255,255,255,.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); cc.fillStyle = gr; cc.fillRect(0, 0, 64, 64);
    const puff = new THREE.CanvasTexture(cv); niSteam = [];
    for (let i = 0; i < 16; i++) { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: puff, color: 0xdfe8ff, transparent: true, depthWrite: false, opacity: 0 })); sp.userData.k = i; scene.add(sp); niSteam.push(sp); }
  }
  skyline.visible = false;
  const d = Math.max(0, -P.z), p = clamp(d / 2000, 0, 1);
  niCable.visible = true;
  camera.getWorldDirection(_niDir);   // steep drop or flat stretch: the mountain follows your eyes, gently
  const want = clamp(Math.asin(clamp(_niDir.y, -1, 1)) + .14, -.4, -.08); niAngle = niAngle === null || state !== 'play' ? want : damp(niAngle, want, 2.2, dt);
  niFar.position.set(camera.position.x * .92, camera.position.y + Math.tan(niAngle) * 260, camera.position.z - 260);
  niFar.rotation.x = .015;
  niFar.visible = !alpineUpdate('niseko', p, niAngle);   // the baked rings with Yotei replace the old cone once loaded (cable, cabins and steam stay)
  niYotei.position.x = lerp(14, -6, p); niYotei.scale.setScalar(lerp(4.6, 5.3, p));   // straight ahead, a little to the right at first and growing as you come down
  // the cabins: one every 80 m along the cable, gliding down at 7 m/s and starting again at the top
  if (state === 'play') niCabinT += dt * 7;
  let tot = 0; const seg = []; for (let i = 0; i < niCabinPts.length - 1; i++) { const l = niCabinPts[i].distanceTo(niCabinPts[i + 1]); seg.push(l); tot += l; }
  niCabins.forEach((c, i) => {
    let s = ((niCabinT + i * tot / niCabins.length) % tot + tot) % tot, j = 0; while (j < seg.length - 1 && s > seg[j]) { s -= seg[j]; j++; }
    const a = niCabinPts[j], b = niCabinPts[j + 1], t = s / seg[j]; c.position.copy(a).lerp(b, t); c.rotation.y = Math.atan2(b.x - a.x, b.z - a.z) + Math.PI / 2; c.visible = true;
  });
  // the steam over the onsen pool: sixteen soft puffs rising and fading, only drawn while you are near
  const zo = -NI_ONSEN, near = Math.abs(P.z - zo) < 340; if (state === 'play') niSteamT += dt;
  const hw = halfW(zo), ou = -(hw + 11), ox = cx(zo) + ou + .6 * 1.25, oz = zo - 2.9 * 1.25, oy = drawnY(ou, zo) + 1.1;
  niSteam.forEach(sp => { if (!near) { sp.visible = false; return; }
    const i = sp.userData.k, t = ((niSteamT * .16 + i / 16) % 1 + 1) % 1;
    sp.visible = true; sp.position.set(ox + Math.sin(i * 2.3 + t * 3) * 1.3 + t * 1.8, oy + t * 6.5, oz + Math.cos(i * 1.7) * 1.1); sp.scale.setScalar(2.2 + t * 4.2); sp.material.opacity = Math.sin(Math.PI * t) * .42; });
}
/* ---- Grindelwald – Alpeekspressen: the models (tools/blender/grindelwald.py -> models/grindelwald.js, loaded the first time the course is ridden),
   what stands along the run (own random stream: no other course is touched) and the view: the Eiger north face, and the gondola from Bort ---- */
let GRIND = null, gwAsked = null;
function loadGrindelwald() {
  if (GRIND) return Promise.resolve();
  return gwAsked || (gwAsked = loadScript('models/grindelwald.js').then(() => {
    GRIND = new Proxy({}, { get: (c, k) => c[k] || (window.GRINDEL_PACK && window.GRINDEL_PACK[k] ? (c[k] = packedGeo(window.GRINDEL_PACK[k])) : null) });
  }).catch(e => { gwAsked = null; console.warn('[grindelwald] the models would not load', e); }));
}
const GW_ROWS = {   // what stands beside the way, by stretch: seven slots that repeat
  g_bachlager: ['hytte1', null, null, 'hytte2', null, 'stolpe', null], g_waldspitz: ['hytte2', 'hytte1', null, 'stadel1', 'hytte1', null, 'wall'],
  g_nodhalten: ['chalet1', 'stadel1', 'chalet3', 'stadel2', 'wall', 'chalet2', null], g_plataet: ['hytte1', null, 'hytte2', null, null, 'stolpe', null],
  g_bort: ['hytte2', 'chalet3', null, 'hytte1', 'wall', null, 'chalet1'], g_chapf: ['chalet2', 'stadel2', 'chalet1', 'chalet3', 'wall', 'stadel1', null],
  g_milchbach: ['chalet1', 'chalet4', 'chalet2', 'chalet3', 'chalet4', 'wall', 'chalet1'] };
function grindelwaldChunk(chunk, index, z0, fairy, fcol) {
  if (!GRIND) return;
  let s = (Math.abs(index * 7919 + runSalt * 13) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);   // its own stream
  const solid = [], windows = [], ramps = [];
  const here = z => z <= z0 && z > z0 - CH;
  const ground = (u, z, r = 2.6) => Math.min(drawnY(u, z), drawnY(u - r, z), drawnY(u + r, z), drawnY(u, z - r), drawnY(u, z + r)) - .12;
  const put = (pack, name, u, z, ry, y, sc = 1, pitch = 0) => {
    const g = pack && pack[name]; if (!g) return;
    const M = new THREE.Matrix4().compose(new THREE.Vector3(cx(z) + u, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, ry, 0, 'YXZ')), new THREE.Vector3(sc, sc, sc));
    solid.push(g.clone().applyMatrix4(M)); const w = pack[name + 'Win']; if (w) windows.push(w.clone().applyMatrix4(M));
  };
  const lantern = (u, z, y, sc = 2.2) => { const g = new THREE.Sprite(lampGlowMat); g.position.set(cx(z) + u, y, z); g.scale.setScalar(sc); chunk.group.add(g); };
  const lights = (z, a, b, top, sag, n = 34) => {   // a string of lights across the way
    for (let i = 0; i <= n; i++) { const t = i / n, u = a + (b - a) * t, y = gY(0, z) + top - sag * (1 - (2 * t - 1) ** 2); fairy.push(cx(z) + u, y, z); const c = FAIRY[i % 2 ? 1 : 0]; fcol.push(1.9, 1.35 + (i % 3) * .08, .55 + c.b * .1); }
  };
  for (const j of GW_JUMPS) {   // big kickers
    const zc = -(j.d - j.L / 2); if (!here(zc)) continue;
    const u = freeLine(zc), W = j.big ? 8.2 : 7.4;
    chunk.ramps.push(j.big ? { z: zc, u, w: W, L: j.L, H: j.H, big: true } : { z: zc, u, w: W, L: j.L, H: j.H, soft: true });
    ramps.push(hoppRampGeo(u, zc, W, j.L, j.H, !j.big));
    for (const sd of [-1, 1]) { const f = flagProto.clone(), fu = u + sd * 5.9; xf(f, cx(zc) + fu, gY(fu, zc), zc, 0, 0, 0, 1.3); chunk.group.add(new THREE.Mesh(f, vcMat)); }
  }
  // a marker post every 40 m on alternate sides: the line of the run
  { const z = z0 - 14, d = -z, side = index % 2 ? 1 : -1; if (d > 60 && d < 1990) { const u = side * (halfW(z) + 1.9); put(GRIND, 'stolpe', u, z, R() * 6, ground(u, z, .4) + .05, 1.15); } }
  // signature 1: the start terrace, a mountain restaurant on the left and a log hut, with the Eiger straight ahead
  if (here(-70)) { const z = -70, u = -(halfW(z) + 12); put(GRIND, 'gasthaus', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 5), 1.15); lantern(u + 7, z + 3, ground(u + 7, z) + 3.4, 6); }
  if (here(-120)) { const z = -120, u = -(halfW(z) + 8); put(GRIND, 'hytte2', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 3), 1.1); lantern(u + 3, z + 2, ground(u + 3, z) + 2.4, 3.4); }
  // Bachläger: two huts by the run
  for (const [d, side] of [[320, -1], [352, 1]]) if (here(-d)) { const z = -d, u = side * (halfW(z) + 7.5); put(GRIND, 'hytte1', u, z, pathYaw(z) - side * Math.PI / 2, ground(u, z, 3), 1.1); lantern(side * (halfW(z) + 2), z, gY(side * (halfW(z) + 2), z) + 2.6, 2.6); }
  // signature 2: Waldspitz, a big mountain restaurant at the bend with strings of lights over the way
  if (here(-500)) { const z = -500, u = -(halfW(z) + 11); put(GRIND, 'gasthaus', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 5), 1.2); lantern(u + 7, z + 3, ground(u + 7, z) + 3.4, 7); }
  // signature 3: the gondola station at Bort, and the pylons that carry the cabins down beside you
  if (here(-GW_BORT)) { const z = -GW_BORT, u = -(halfW(z) + 17); put(GRIND, 'stasjon', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 6), 1.12); lantern(u + 8, z + 3, ground(u + 8, z) + 3.6, 7); }
  for (const dm of GW_MASTS) if (here(-dm)) { const z = -dm, u = -(halfW(z) + 17); put(GRIND, 'mast', u, z, pathYaw(z), ground(u, z, 1.5) + .1, 1); }
  // the village church, left of the way near the end
  if (here(-1892)) { const z = -1892, u = -(halfW(z) + 11); put(GRIND, 'kirke', u, z, pathYaw(z) + Math.PI / 2, ground(u, z, 5), 1.05); lantern(u + 6, z + 3, ground(u + 6, z) + 3, 5); }
  // snow-capped boulders at the rocky edge above the tree line
  { const id = gwPart(-z0 + 20).id;
    if (id === 'g_faulhorn' || id === 'g_bachlager') for (let k = 0; k < 2; k++) {
      const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, u = side * (halfW(z) + 2.5 + R() * 8), nm = R() < .5 ? 'blokk0' : 'blokk1'; if (side > 0 && gwOpen(-z) > .6 && Math.abs(u) > halfW(z) + 6) continue;
      put(GRIND, nm, u, z, R() * 6, ground(u, z, 1) + .02, .9 + R() * .6);
    } }
  // chalets, granaries on stilts, dry-stone walls and log huts, by stretch
  for (let k = 0; k < 3; k++) {
    const z = z0 - 6 - k * 13, d = -z, kinds = GW_ROWS[gwPart(d).id]; if (!kinds || d > 1990) continue;
    for (const side of [-1, 1]) {
      if (side > 0 && gwOpen(d) > .12) continue;
      const pick = kinds[((((index * 3 + k) * 2 + (side > 0 ? 3 : 0)) % 7) + 7) % 7]; if (!pick || nearJump(d, 12, 20)) continue;
      if (d > 1860 && d < 1925 && side < 0 && Math.abs(d - 1892) < 30) continue;   // the church stands here
      const hw = halfW(z), pyaw = pathYaw(z), ry = pyaw - side * Math.PI / 2 + (R() - .5) * .22;
      if (pick === 'wall') { const u = side * (hw + 2.4); put(FLOY, R() < .5 ? 'wallA' : 'wallB', u, z, pyaw, gY(u, z) - .1, 1, pathPitch(z)); continue; }
      if (pick === 'stolpe') { const u = side * (hw + 1.9); put(GRIND, 'stolpe', u, z, R() * 6, ground(u, z, .4) + .05, 1.15); continue; }
      const big = pick.startsWith('chalet'), u = side * (hw + (big ? 8.6 : 6.2) + R() * 2.2);
      if (side < 0 && d > 1380 && d < 1500 && Math.abs(u) > hw) continue;   // the station stands here
      put(GRIND, pick, u, z + (R() - .5) * 2, ry, ground(u, z, big ? 4 : 2), big ? 1 : pick.startsWith('stadel') ? 1.2 : 1);
      if (pick.startsWith('stadel')) put(GRIND, 'stadel1', u + side * 4.6, z + 5, ry + .3, ground(u + side * 4.6, z + 5, 1.6), 1.1);
      lantern(side * (hw + 2.2), z, gY(side * (hw + 2.2), z) + 2.6, 2.4);
    }
  }
  // strings of lights over the way at Waldspitz, Nodhalten, Bort and in the village
  for (const dz of [10, 30]) { const z = z0 - dz, d = -z; if (((d > 470 && d < 530) || (d > 1020 && d < 1080) || (d > 1400 && d < 1470) || (d > 1790 && d < 1990)) && !nearJump(d, 14, 30)) lights(z, -halfW(z) - 2.6, halfW(z) + 3.4, 7.2, 1.4); }
  for (let k = 0; k < 8; k++) {   // the Christmas market: stalls on the right near the finish, a big tree beside the way and one beyond the line
    const z = z0 - 2.5 - k * 5, d = -z; if (d < 1830 || d > 1960) continue;
    const n = index * 8 + k; if (((n % 4) + 4) % 4 !== 1) continue;
    const su = halfW(z) + 3.2; put(FLOY, n % 8 < 4 ? 'stallRed' : 'stallGreen', su, z, pathYaw(z) - Math.PI / 2, gY(su, z) - .06); lantern(halfW(z) + 2.4, z, gY(su, z) + 2.1, 3.2);
  }
  for (const [d, u, sc] of [[1930, 1, 1.05], [2064, 0, 1.3]]) if (here(-d)) { const z = -d, x = u ? u * (halfW(z) + 4.2) : 0; put(FLOY, 'xmas', x, z, 0, gY(x, z) - .2, sc); lantern(x, z, gY(x, z) + 6 * sc, 12); }
  if (RACE && index === RACE_LEN / CH && HOPP && HOPP.portal) { const g = HOPP.portal.clone(), z = -RACE_LEN; xf(g, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); solid.push(g); if (HOPP.portalWin) { const w = HOPP.portalWin.clone(); xf(w, cx(z), gY(0, z) - .1, z, 0, pathYaw(z), 0, 1.1); windows.push(w); } }
  const mesh = (list, mat, shadow) => { if (!list.length) return; const m = new THREE.Mesh(merge(list), mat); m.userData.own = true; m.receiveShadow = true; m.castShadow = !!shadow; chunk.group.add(m); list.forEach(g => g.dispose()); };
  mesh(solid, vcMat, true); mesh(ramps, hoppSideMat); mesh(windows, flWinMat);
}
/* the view: the Eiger north face on the right, ranges of snow behind and a wooded ridge in front, all fading into the mist; the gondola cabins glide down
   from Bort on a cable beside the run */
let gwFar = null, gwEiger = null, gwAngle = null, gwCable = null, gwCabins = [], gwCabinT = 0, gwCabinPts = null; const _gwDir = new THREE.Vector3();
function gwCablePoints() {   // the cable: pylon head to pylon head, with a little sag between them
  const pts = [], heads = GW_MASTS.map(dm => { const z = -dm, u = -(halfW(z) + 17); return new THREE.Vector3(cx(z) + u, gY(u, z) + 14.4, z); });
  heads.unshift((() => { const z = -GW_BORT, u = -(halfW(z) + 17) + 3; return new THREE.Vector3(cx(z) + u + 2, gY(u, z) + 4.6, z + 7); })());
  for (let i = 0; i < heads.length - 1; i++) for (let k = 0; k < 8; k++) { const t = k / 8, p = heads[i].clone().lerp(heads[i + 1], t); p.y -= 2.6 * 4 * t * (1 - t); pts.push(p); }
  pts.push(heads[heads.length - 1]); return pts;
}
function updateGrindelFar(dt) {
  const show = LV.id === 'grindelwald' && !PICK && !!GRIND;
  if (!show) { if (gwFar) { gwFar.visible = false; gwCable.visible = false; gwCabins.forEach(c => c.visible = false); } alpineHide('grindelwald'); return; }
  if (!gwFar) {
    gwFar = new THREE.Group();
    const mist = new THREE.Color(0x9fb0d8);
    const ridge = (z, base, amp, seed, crest, firs) => {
      let k = seed; const rn = () => (k = (k * 16807) % 2147483647, (k - 1) / 2147483646);
      const N = firs ? 300 : 140, pos = [], col = [], idx = [], top = new THREE.Color(crest);
      for (let i = 0; i <= N; i++) {
        const x = -900 + 1800 * i / N;
        const y = base + amp * (.55 * Math.sin(x * .0071 + seed) + .3 * Math.sin(x * .017 + seed * 2.7) + .15 * Math.sin(x * .043 + seed * 4)) + (firs && i % 2 ? .4 + rn() * 1.1 : 0);
        for (const [yy, c] of [[y, top], [y - 30, top.clone().lerp(mist, .6)], [-520, mist]]) { pos.push(x, yy, 0); col.push(c.r, c.g, c.b); }
      }
      for (let i = 0; i < N; i++) for (let r = 0; r < 2; r++) { const a = i * 3 + r, b = a + 1, d = a + 3, e = d + 1; idx.push(a, b, d, b, e, d); }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide })); m.position.z = z; gwFar.add(m);
    };
    ridge(-440, 62, 62, 7, 0xf0d2d8, false);   // the far snow ranges (the Monch and Jungfrau side), lit rose
    ridge(-330, 34, 40, 11, 0xb2bbe6, false);  // the next range, in blue shade
    gwEiger = new THREE.Mesh(GRIND.eiger, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false })); gwEiger.scale.setScalar(5.4); gwEiger.position.set(60, -52, -175); gwFar.add(gwEiger);
    ridge(-150, 2, 14, 29, 0x4a5a94, true);    // a wooded ridge nearest to you
    const pos = [], col = []; let q = 61; const rr = () => (q = (q * 16807) % 2147483647, (q - 1) / 2147483646);
    for (let i = 0; i < 90; i++) { const cl = [-190, -96, -12, 74, 168][i % 5], w = .45 + rr() * .6; pos.push(cl + (rr() - .5) * 52, -9 + Math.pow(rr(), 2) * 8, -60); col.push(2.2 * w, 1.5 * w, .7 * w); }   // a few windows far off in the valley
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); pg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    gwFar.add(new THREE.Points(pg, new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, fog: false })));
    gwFar.traverse(o => { o.frustumCulled = false; }); scene.add(gwFar);
    gwCabinPts = gwCablePoints();   // the cable: two thin crossed ribbons, so it shows from every side
    { const pos_ = [], idx_ = []; let n = 0; for (let i = 0; i < gwCabinPts.length - 1; i++) { const a = gwCabinPts[i], b = gwCabinPts[i + 1];
        for (const [dx, dy] of [[.09, 0], [0, .09]]) { pos_.push(a.x - dx, a.y - dy, a.z, a.x + dx, a.y + dy, a.z, b.x + dx, b.y + dy, b.z, b.x - dx, b.y - dy, b.z); idx_.push(n, n + 1, n + 2, n, n + 2, n + 3); n += 4; } }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos_, 3)); g.setIndex(idx_);
      gwCable = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x2a2e36, side: THREE.DoubleSide })); gwCable.frustumCulled = false; scene.add(gwCable); }
    for (let i = 0; i < 5; i++) { const c = new THREE.Group(); c.add(new THREE.Mesh(GRIND.gondel, vcMat), new THREE.Mesh(GRIND.gondelWin, flWinMat)); c.scale.setScalar(1.25); scene.add(c); gwCabins.push(c); }
  }
  skyline.visible = false;
  const d = Math.max(0, -P.z), p = clamp(d / 2000, 0, 1);
  gwCable.visible = true; const alp = alpineUpdate('grindelwald', p, gwAngle === null ? -.14 : gwAngle); gwFar.visible = !alp;   // the baked alpine rings (Eiger on the right, then ahead) replace the old ridges
  camera.getWorldDirection(_gwDir);   // steep drop or flat stretch: the mountain follows your eyes, gently
  const want = clamp(Math.asin(clamp(_gwDir.y, -1, 1)) + .14, -.4, -.08); gwAngle = gwAngle === null || state !== 'play' ? want : damp(gwAngle, want, 2.2, dt);
  gwFar.position.set(camera.position.x * .92, camera.position.y + Math.tan(gwAngle) * 260, camera.position.z - 260);
  gwFar.rotation.x = .015;
  const halfH = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);   // a phone held upright sees little to the side: keep the mountain in view
  gwEiger.position.x = Math.tan(lerp(Math.min(.3, halfH * .62), Math.min(.1, halfH * .4), p)) * 430;   // on the right at first, rising straight ahead as you come down into the village
  // the cabins: one every 70 m along the cable, gliding down at 7 m/s and starting again at the top
  if (state === 'play') gwCabinT += dt * 7;
  let tot = 0; const seg = []; for (let i = 0; i < gwCabinPts.length - 1; i++) { const l = gwCabinPts[i].distanceTo(gwCabinPts[i + 1]); seg.push(l); tot += l; }
  gwCabins.forEach((c, i) => {
    let s = ((gwCabinT + i * tot / gwCabins.length) % tot + tot) % tot, j = 0; while (j < seg.length - 1 && s > seg[j]) { s -= seg[j]; j++; }
    const a = gwCabinPts[j], b = gwCabinPts[j + 1], t = s / seg[j]; c.position.copy(a).lerp(b, t); c.rotation.y = Math.atan2(b.x - a.x, b.z - a.z) + Math.PI / 2; c.visible = true;
  });
}
/* Lofoten's view: a twin-horned summit (the anchor, always ahead on the left) and a hazier wall of peaks behind it, over the fjord. Baked colours. */
let lofFar = null, lofHead = 0, lofT = 0; const _lofDir = new THREE.Vector3();
function updateLofFar(dt) {
  const show = LV.id === 'lofoten' && !PICK && !!LOF2;
  for (let i = lofFlash.length - 1; i >= 0; i--) { const f = lofFlash[i]; if (!f.core.parent) { lofFlash.splice(i, 1); continue; } lofT += dt / Math.max(1, lofFlash.length); const k = .8 + .5 * Math.max(0, Math.sin(lofT * 1.7)) ** 3; f.halo.scale.setScalar(22 * k); }
  if (!show) { if (lofFar) lofFar.visible = false; alpineHide('lofoten'); return; }
  if (!lofFar) {
    lofFar = new THREE.Group();
    const mk = (g, sc) => { const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false })); m.scale.setScalar(sc); lofFar.add(m); return m; };
    lofFar.A = mk(LOF2.ankerA, 2.7); lofFar.B = mk(LOF2.ankerB, 3.7);
    lofFar.traverse(o => { o.frustumCulled = false; }); scene.add(lofFar);
  }
  camera.getWorldDirection(_lofDir);
  const yaw = Math.atan2(_lofDir.x, -_lofDir.z), halfH = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);   // a phone held upright sees little to the side
  const want = yaw * .5 - Math.min(.2, halfH * .5); lofHead = state !== 'play' ? want : damp(lofHead, want, 1.5, dt);
  const place = (m, D, h, y) => { m.position.set(camera.position.x + Math.sin(h) * D, camera.position.y + y, camera.position.z - Math.cos(h) * D); m.rotation.y = -h; };
  place(lofFar.A, 440, lofHead, -17); place(lofFar.B, 700, lofHead - .5, -30);
  lofFar.visible = !alpineUpdate('lofoten', 0, clamp(Math.asin(clamp(_lofDir.y, -1, 1)) + .14, -.4, -.08));   // the baked peaks stand still in the world; the old pair swung round with the steering
}
/* ---- Fløyen: super-G gates (flGate) and snow stakes along the edges (flGuides). Only to look at: the gates count as before ---- */
/* the gates are set as in a super-G: on each side a cloth stretched between two thin poles, red and blue by turns, so the gate
   you are heading for and the one after it are told apart at a glance */
const FL_GATE = { panel: 1.45, colours: [[.78, .035, .02], [.015, .11, .72]] };
function flGate(chunk, gu, gz, gw) {
  const rgb = FL_GATE.colours[Math.abs(Math.round((-gz - 8) / 40)) % 2], parts_ = [];
  const keep = (g, x, y, z, ry) => { paintRGB(g, rgb[0], rgb[1], rgb[2]); g.deleteAttribute('uv'); xf(g, x, y, z, 0, ry, 0, 1); parts_.push(g); };
  for (const side of [-1, 1]) {
    const inner = gu + side * gw / 2, outer = inner + side * FL_GATE.panel, yi = gY(inner, gz), yo = gY(outer, gz), yaw = pathYaw(gz);
    for (const [u, y] of [[inner, yi], [outer, yo]]) keep(new THREE.CylinderGeometry(.04, .05, 2.45, 6).toNonIndexed(), cx(gz) + u, y + 1.14, gz, 0);
    const cloth = new THREE.BoxGeometry(FL_GATE.panel - .04, .98, .035, 8, 1, 1).toNonIndexed(), p = cloth.attributes.position;
    for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + Math.sin((p.getX(i) / FL_GATE.panel + .5) * Math.PI * 2) * .045);   // a little slack in it
    cloth.computeVertexNormals(); cloth.rotateZ(Math.atan2((yo - yi) * side, FL_GATE.panel));   // follows the ground from pole to pole
    keep(cloth, cx(gz) + (inner + outer) / 2, (yi + yo) / 2 + 1.66, gz, yaw);
  }
  const m = new THREE.Mesh(merge(parts_), hoppArenaMat); m.userData.own = true; m.castShadow = true; chunk.group.add(m); parts_.forEach(g => g.dispose());
}
function flGuides(chunk, z0, walls, windows) {
  const piece = (geo, rgb, x, y, z, ry = 0) => { const g = geo.toNonIndexed(); paintRGB(g, rgb[0], rgb[1], rgb[2]); g.deleteAttribute('uv'); xf(g, x, y, z, 0, ry, 0, 1); return g; };
  for (let k = 0; k < 4; k++) {   // snow stakes with reflectors, both sides, every ten metres
    const z = z0 - 5 - k * 10, d = -z; if (d < 10 || d > 1200 || Math.abs(d - FL_BRIDGE) < 11) continue;
    for (const side of [-1, 1]) {
      const u = side * (halfW(z) + .75), y = gY(u, z), x = cx(z) + u;
      walls.push(piece(new THREE.CylinderGeometry(.04, .055, 1.5, 5), [.55, .13, .02], x, y + .7, z));
      windows.push(piece(new THREE.BoxGeometry(.13, .17, .13), side < 0 ? [.75, .62, .35] : [.95, .3, .06], x, y + 1.36, z));
    }
  }
}
/* ---- set dressing kit (Tirol chase run + Lofoten): small original props built from a few boxes/prisms, painted per vertex and merged into
   one mesh per chunk (windows in a second one). Every user draws from its own random stream, so the old courses stay as they were. ---- */
function gableGeo(w, h, d) {   // a prism: roof or gable end, ridge along z
  const a = [-w / 2, 0, -d / 2], b = [w / 2, 0, -d / 2], c = [0, h, -d / 2], a2 = [-w / 2, 0, d / 2], b2 = [w / 2, 0, d / 2], c2 = [0, h, d / 2];
  const tris = [[a2, b2, c2], [b, a, c], [a, a2, c2], [a, c2, c], [b2, b, c], [b2, c, c2], [a, b, b2], [a, b2, a2]], p = [], mid = [0, h / 3, 0];
  for (const t of tris) {   // wind every face outwards
    const [A, B, C] = t, ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, cxm = (A[0] + B[0] + C[0]) / 3 - mid[0], cym = (A[1] + B[1] + C[1]) / 3 - mid[1], czm = (A[2] + B[2] + C[2]) / 3 - mid[2];
    const o = nx * cxm + ny * cym + nz * czm >= 0 || (A[1] === 0 && B[1] === 0 && C[1] === 0 && ny < 0) ? t : [A, C, B]; for (const q of o) p.push(q[0], q[1], q[2]);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.computeVertexNormals(); return g;
}
function propKit() {
  const solid = [], glass = [], F = new THREE.Matrix4(), L = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3();
  const put = (geo, rgb, lx, ly, lz, ry, rz, into) => { const g = paintRGB(geo, rgb[0], rgb[1], rgb[2]); L.compose(v.set(lx, ly, lz), q.setFromEuler(e.set(0, ry, rz)), s.set(1, 1, 1)); g.applyMatrix4(L).applyMatrix4(F); into.push(g); };
  const api = {
    at(x, y, z, ry = 0, sc = 1) { F.compose(v.set(x, y, z), q.setFromEuler(e.set(0, ry, 0)), s.set(sc, sc, sc)); return api; },
    box(rgb, lx, ly, lz, w, h, d, ry = 0, rz = 0) { put(new THREE.BoxGeometry(w, h, d), rgb, lx, ly, lz, ry, rz, solid); return api; },
    win(rgb, lx, ly, lz, w, h, ry = 0) { put(new THREE.BoxGeometry(w, h, .06), rgb, lx, ly, lz, ry, 0, glass); return api; },
    cone(rgb, lx, ly, lz, r, h, seg = 4, ry = 0) { put(new THREE.ConeGeometry(r, h, seg), rgb, lx, ly + h / 2, lz, ry, 0, solid); return api; },
    cyl(rgb, lx, ly, lz, r0, r1, h, seg = 5) { put(new THREE.CylinderGeometry(r1, r0, h, seg), rgb, lx, ly + h / 2, lz, 0, 0, solid); return api; },
    roof(rgb, lx, ly, lz, w, h, d, ry = 0) { put(gableGeo(w, h, d), rgb, lx, ly, lz, ry, 0, solid); return api; },
    done(chunk, intoSolid, intoGlass) {   // given the chunk's own part lists, the props ride along in its merged meshes: no extra draw calls
      if (intoSolid) { intoSolid.push(...solid); intoGlass.push(...glass); return; }
      for (const [list, mat] of [[solid, vcMat], [glass, flWinMat]]) if (list.length) { const m = new THREE.Mesh(merge(list), mat); m.userData.own = true; if (mat === vcMat) m.receiveShadow = true; chunk.group.add(m); list.forEach(g => g.dispose()); }
    }
  };
  return api;
}
/* a small hut: walls, snowy gable roof, lit windows. Local +z faces the run. */
function hutKit(k, x, y, z, ry, w, h, d, wall, lit = true, sc = 1) {
  k.at(x, y, z, ry, sc).box(wall, 0, h / 2, 0, w, h, d).roof([.84, .88, .98], 0, h, 0, w + .7, w * .36, d + .7).roof(wall.map(c => c * .8), 0, h, 0, w * .99, w * .3, d * 1.01);
  if (lit) { k.win([1, .78, .42], -w * .24, h * .58, d / 2 + .02, .55, .65).win([1, .78, .42], w * .24, h * .58, d / 2 + .02, .55, .65); k.win([1, .7, .35], 0, h * .52, -d / 2 - .02, .5, .6); }
}
const glowPtsMat = new THREE.PointsMaterial({ map: glowTex, size: 3.4, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true });
function glowPoints(chunk, list) {   // all the soft lamp glows of a chunk in one draw call (a sprite each would be one call each)
  if (!list.length) return; const pos = [], col = [];
  for (const [x, y, z, sc] of list) { pos.push(x, y, z); const k = sc / 3.4; col.push(1 * k, .76 * k, .48 * k); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const m = new THREE.Points(g, glowPtsMat); m.userData.own = true; chunk.group.add(m);
}
const FAIRY_WARM = [[1.9, 1.35, .55], [1.9, 1.5, .8], [1.9, .45, .35], [.5, 1.7, .6]];
function tirolChunk(chunk, index, z0, fairy, fcol, parts, wins) {   // chase run only: the calendar's Tirol days keep their old look
  let s = (Math.abs(index * 9151 + runSalt * 17) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);
  const gl = [], k = propKit(), mid = z0 - CH / 2, shelf = vfac(mid), wood = [.34, .2, .11], snow = [.86, .9, 1];
  const face = (z, side) => pathYaw(z) + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
  for (const side of [-1, 1]) {
    // a picket fence all along the edge, snow on the rails, with a gap at every torch
    for (let z = z0 - 1.2; z > z0 - CH; z -= 2.5) {
      if ([0, 1, 2, 3].some(i => Math.abs(z - (z0 - 1 - i * 10)) < .5)) continue;
      const u = side * (halfW(z) + .64), y = gY(u, z);
      k.at(cx(z) + u, y, z, pathYaw(z)).box(wood, 0, .5, 0, .12, 1.0, .12).cone([.5, .32, .18], 0, 1.0, 0, .09, .15, 4, .78)
        .box(wood, 0, .38, -1.25, .06, .07, 2.5).box(wood, 0, .78, -1.25, .06, .07, 2.5).box(snow, 0, .86, -1.25, .15, .05, 2.5);
    }
    // string lights from torch to torch
    for (let i = 0; i < 4; i++) {
      const za = z0 - 1 - i * 10, N = 14;
      for (let j = 0; j <= N; j++) { const t = j / N, z = za - 10 * t, u = side * (halfW(z) + .4), c = FAIRY_WARM[j % 4 === 0 ? 2 + ((j / 4 + index + i) & 1) : j % 2 ? 1 : 0];
        fairy.push(cx(z) + u, gY(u, z) + 2.25 - .75 * 4 * t * (1 - t), z); fcol.push(c[0], c[1], c[2]); }
    }
    // a wayside shrine now and then: post, little roof, a candle in the niche
    if (R() < (shelf > .45 ? .3 : .5) && (index + (side > 0 ? 1 : 0)) % 2 === 0) {
      const z = z0 - 8 - R() * (CH - 16), u = side * (halfW(z) + .5), y = gY(u, z), yaw = face(z, side);
      k.at(cx(z) + u, y, z, yaw).box(wood, 0, .85, 0, .26, 1.7, .26).roof([.84, .88, .98], 0, 1.7, 0, .95, .38, .95).roof([.3, .18, .1], 0, 1.7, 0, .75, .3, .75)
        .box([.9, .85, .8], 0, 1.35, .15, .3, .38, .06).win([1, .78, .42], 0, 1.35, .19, .16, .24).box(wood, 0, 2.25, 0, .07, .42, .07).box(wood, 0, 2.33, 0, .26, .07, .07);
      gl.push([cx(z) + u - side * .2, y + 1.4, z, 1.7]);
    }
  }
  if (shelf > .45) {   // on the village shelf: barns, hay racks and woodpiles close to the run
    for (const side of [-1, 1]) {
      if (R() < .75) { const z = z0 - 9 - R() * (CH - 18), u = side * (halfW(z) + 4.6 + R() * 3); hutKit(k, cx(z) + u, gY(u, z) - .1, z, face(z, side) + (R() - .5) * .3, 3.3, 2.1, 4.4, [.3, .19, .11], R() < .5); }
      if (R() < .8) { const z = z0 - 6 - R() * (CH - 12), u = side * (halfW(z) + 2.4 + R() * 1.4), y = gY(u, z), yaw = pathYaw(z) + (R() - .5) * .3;
        k.at(cx(z) + u, y, z, yaw); for (let i = -1; i <= 1; i++) k.box(wood, i * 1.4, .9, 0, .12, 1.8, .12).box(wood, i * 1.4, 1.2, 0, 1.4, .06, .08);   // the hay rack
        k.box(wood, 0, .5, 0, 2.9, .06, .08).box(wood, 0, .9, 0, 2.9, .06, .08).box(snow, 0, 1.85, 0, 3.0, .12, .3).box([.62, .56, .3], 0, 1.15, 0, 2.7, .8, .22); }
      if (R() < .6) { const z = z0 - 5 - R() * (CH - 10), u = side * (halfW(z) + 1.7), y = gY(u, z); k.at(cx(z) + u, y, z, pathYaw(z));   // woodpile
        for (let r = 0; r < 3; r++) k.box(r % 2 ? [.4, .24, .12] : [.34, .2, .11], 0, .2 + r * .26, 0, 1.6 - r * .15, .24, .6); k.box(snow, 0, .86, 0, 1.4, .1, .72); }
    }
  }
  glowPoints(chunk, gl); k.done(chunk, parts, wins);
}

/* Tirol race: village life all along the run. Houses, chapels, hay racks, barns and signposts close to the edge, one every 40 m, a church
   with a tower in the middle, chimneys that smoke and windows that glow into the snow. Own random stream (never R()), no colliders. */
let tiSmokeT = 0, tiSmokeMat = null;
function tirolSmokeMat() {
  return tiSmokeMat || (tiSmokeMat = new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uMap: { value: glowTex } }, transparent: true, depthWrite: false,
    vertexShader: 'attribute float aPh; attribute float aSz; uniform float uT; varying float vA; varying float vT; void main(){ float t = fract(uT * .09 + aPh); vec3 p = position + vec3(t * 5.0 + sin(uT * .4 + aPh * 20.0) * t, t * 7.5, t * 1.5); vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = clamp(aSz * (1.0 + t * 2.6) * 420.0 / max(-mv.z, 1.0), 2.0, 90.0); vA = (1.0 - t) * min(t * 5.0, 1.0); vT = t; }',
    fragmentShader: 'uniform sampler2D uMap; varying float vA; varying float vT; void main(){ vec4 c = texture2D(uMap, gl_PointCoord); vec3 col = mix(vec3(.62, .52, .46), vec3(.34, .4, .58), vT); gl_FragColor = vec4(col, c.a * vA * .42); }'
  }));
}
function tirolRace(chunk, index, z0, fairy, fcol, parts, wins) {
  let s = (Math.abs(index * 7919 + 4421) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);
  const k = propKit(), gl = [], smoke = [], wood = [.36, .22, .12], dark = [.26, .15, .08], snow = [.88, .92, 1], plaster = [.78, .7, .55], stone = [.5, .48, .46], hw = halfW(z0 - CH / 2);
  const WARM = [1, .78, .42], pink = [.85, .18, .26], red = [.78, .12, .1], green = [.18, .42, .2];
  const face = (z, side) => pathYaw(z) + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
  const lamp = (x, y, z, sc) => gl.push([x, y, z, sc]);
  // the terrain falls away like a cliff just outside the run, so every building stands on a stone terrace at the level of the edge
  const pad = (x, y, z, yaw, wid, dep, h, fwd) => { if (h > .3) k.at(x, y, z, yaw).box([.34, .36, .46], 0, -h / 2 - .15, fwd, wid, h, dep).box(snow, 0, -.1, fwd, wid + .1, .2, dep + .1); };
  // a Tyrolean house: stone ground floor, timber upper floor with a balcony and flower boxes, low overhanging snow roof, chimney with smoke
  const house = (x, y, z, yaw, w, d, sc, h = 0) => {
    pad(x, y, z, yaw, w + 2.4, d + 3.6, h, 1.4);
    const wy = (lx, ly, lz) => [x + (lx * Math.cos(yaw) + lz * Math.sin(yaw)) * sc, y + ly * sc, z + (-lx * Math.sin(yaw) + lz * Math.cos(yaw)) * sc], h1 = 2.5, h2 = 2.4, fz = d / 2;
    k.at(x, y, z, yaw, sc).box(stone, 0, -.9, 0, w + .3, 1.8, d + .3).box(plaster, 0, h1 / 2, 0, w, h1, d).box(wood, 0, h1 + h2 / 2, 0, w + .25, h2, d + .25)
      .roof(snow, 0, h1 + h2, 0, w + 1.9, w * .26, d + 1.9).roof([.32, .2, .13], 0, h1 + h2 - .05, 0, w + 1.7, w * .24, d + 1.7)
      .box(dark, 0, h1 + .05, fz + .15, w + .3, .12, .12).box(dark, 0, h1 + h2 - .1, fz + .15, w + .3, .12, .12);
    for (const sx of [-1, 1]) k.box(dark, sx * (w / 2 + .1), h1 + h2 / 2, fz + .1, .14, h2, .14);
    // balcony along the front of the upper floor, railing and flower boxes
    k.box(wood, 0, h1 + .05, fz + .6, w * .92, .14, 1.2).box(dark, 0, h1 + .95, fz + 1.18, w * .92, .08, .08);
    for (let i = -3; i <= 3; i++) k.box(dark, i * w * .14, h1 + .55, fz + 1.18, .06, .8, .06);
    for (let i = -2; i <= 2; i++) { k.box(R() < .5 ? pink : red, i * w * .17, h1 + 1.12, fz + 1.18, .5, .24, .18).box(green, i * w * .17, h1 + 1.3, fz + 1.18, .46, .12, .2); }
    // windows: shutters, boxes and light behind the glass
    for (const [wx, wyy, up] of [[-w * .27, 1.25, 0], [w * .27, 1.25, 0], [-w * .27, h1 + 1.2, 1], [w * .27, h1 + 1.2, 1]]) {
      const lit = R() < .85; if (lit) k.win(WARM, wx, wyy, fz + .04, .9, 1.05);
      k.box(red, wx - .6, wyy, fz + .1, .24, 1.1, .06).box(red, wx + .6, wyy, fz + .1, .24, 1.1, .06);
      if (!up) k.box(R() < .5 ? pink : red, wx, wyy - .62, fz + .22, .95, .22, .24).box(green, wx, wyy - .46, fz + .22, .9, .1, .2);
      if (lit) { const g = wy(wx, wyy, fz + 2.2); lamp(g[0], g[1], g[2], 2.8); }
    }
    k.box(dark, 0, 1.0, fz + .05, .95, 2.0, .08).win([1, .7, .35], 0, 1.0, fz + .1, .6, 1.5);   // door with light
    { const g = wy(w * .42, 1.9, fz + .6); lamp(g[0], g[1], g[2], 2.4); const g2 = wy(0, .5, fz + 3.5); lamp(g2[0], g2[1], g2[2], 7); }   // lantern at the door, a warm pool on the snow
    // chimney
    const cxl = w * .28, cyl = h1 + h2 + w * .2; k.box([.42, .36, .33], cxl, cyl + .4, -d * .1, .8, 1.6, .8).box(snow, cxl, cyl + 1.25, -d * .1, 1.0, .12, 1.0);
    { const g = wy(cxl, cyl + 1.4, -d * .1); for (let i = 0; i < 5; i++) smoke.push([g[0], g[1], g[2], i / 5, .8 + R() * .5]); }
    // string lights along the eave
    for (let i = 0; i <= 16; i++) { const t = i / 16, g = wy((t - .5) * (w + 1.6), h1 + h2 + .05 - Math.abs(Math.sin(t * 9)) * .1, fz + .95 + 0 * t); fairy.push(g[0], g[1], g[2]); const c = FAIRY_WARM[i % 4]; fcol.push(c[0], c[1], c[2]); }
  };
  const chapel = (x, y, z, yaw, sc, h = 0) => {   // wayside chapel with a bell turret
    pad(x, y, z, yaw, 5.6, 8, h, 1.4);
    k.at(x, y, z, yaw, sc).box(stone, 0, -.6, 0, 3.6, 1.2, 4.6).box(plaster, 0, 1.6, 0, 3.2, 3.2, 4.2).roof(snow, 0, 3.2, 0, 4.4, 1.3, 5.4).roof([.32, .2, .13], 0, 3.15, 0, 4.1, 1.2, 5.1)
      .box(plaster, 0, 4.3, -1.2, 1.1, 1.7, 1.1).cyl([.2, .34, .4], 0, 5.1, -1.2, .8, .15, .9, 8).cone([.2, .34, .4], 0, 5.9, -1.2, .5, 1.4, 8).box([.9, .8, .4], 0, 7.5, -1.2, .08, .7, .08).box([.9, .8, .4], 0, 7.35, -1.2, .4, .08, .08)
      .box(dark, 0, 1.0, 2.12, 1.0, 2.0, .08).win([1, .75, .4], 0, 1.1, 2.18, .7, 1.5).win(WARM, -1.62, 1.9, .2, .7, 1.2, Math.PI / 2).win(WARM, 1.62, 1.9, .2, .7, 1.2, Math.PI / 2);
    const g = [x + Math.sin(yaw) * 2.6 * sc, y + 1.3, z + Math.cos(yaw) * 2.6 * sc]; lamp(g[0], g[1], g[2], 6); lamp(x, y + 6, z, 2.2);
  };
  const barn = (x, y, z, yaw, sc, h = 0) => {   // hay barn with a lit loft door
    pad(x, y, z, yaw, 8.6, 9, h, 1.6);
    k.at(x, y, z, yaw, sc).box(stone, 0, -.5, 0, 6.6, 1, 5.2).box(wood, 0, 1.6, 0, 6.2, 3.2, 4.8).roof(snow, 0, 3.2, 0, 7.8, 2.0, 6.4).roof([.3, .19, .11], 0, 3.15, 0, 7.4, 1.8, 6.0)
      .box(dark, -1.5, 1.2, 2.45, 2.0, 2.4, .08).box(dark, 1.5, 2.6, 2.45, 1.2, 1.2, .08).win([1, .72, .38], 1.5, 2.6, 2.5, .8, .8)
      .box([.6, .52, .28], 2.4, 3.9, 2.0, 2.0, .5, 1.2);
    const g = [x + Math.sin(yaw) * 3.5 * sc, y + 2.4, z + Math.cos(yaw) * 3.5 * sc]; lamp(g[0], g[1], g[2], 4);
  };
  const hayRack = (x, y, z, yaw, h = 0) => {   // Heuhiefler: open frame with hay under a little roof
    pad(x, y, z, yaw, 4.4, 2.6, h, .4);
    k.at(x, y, z, yaw); for (let i = -1; i <= 1; i++) k.box(wood, i * 1.5, 1.0, 0, .14, 2.0, .14).box(wood, i * 1.5, 1.3, 0, 1.6, .06, .08);
    k.box(wood, 0, .55, 0, 3.2, .06, .08).box(wood, 0, 1.0, 0, 3.2, .06, .08).box(snow, 0, 2.1, 0, 3.4, .14, .5).box([.64, .58, .3], 0, 1.3, 0, 3.0, .9, .26);
  };
  const signpost = (x, y, z, yaw, h = 0) => {   // finger post with boards and a lantern
    pad(x, y, z, yaw, 2, 2, h, .3);
    k.at(x, y, z, yaw).box(wood, 0, 1.4, 0, .16, 2.8, .16).box([.5, .34, .18], .5, 2.3, .1, 1.0, .26, .05, 0, .12).box([.5, .34, .18], -.45, 1.85, .1, .9, .26, .05, 0, -.1).box([.5, .34, .18], .4, 1.45, .1, .8, .26, .05, 0, .08)
      .box(snow, 0, 2.85, 0, .4, .08, .4).box([.2, .2, .2], .75, 2.55, .2, .02, .02, .02);
    lamp(x, y + 2.7, z, 2.4);
  };
  const cross = (x, y, z, yaw, h = 0) => {   // Wegkreuz under a tiny roof, a candle at the foot
    pad(x, y, z, yaw, 2.2, 2.2, h, .3);
    k.at(x, y, z, yaw).box(wood, 0, 1.3, 0, .2, 2.6, .2).box(wood, 0, 2.1, 0, .9, .16, .16).roof(snow, 0, 2.7, 0, 1.4, .5, 1.1).roof([.3, .19, .11], 0, 2.65, 0, 1.2, .45, .95).box([.8, .78, .75], 0, .3, .35, .3, .5, .3).win(WARM, 0, .35, .52, .16, .26);
    lamp(x, y + .8, z + .3, 3.2);
  };
  const church = (x, y, z, yaw, sc, h = 0) => {   // the big one: nave, lit tower with a clock, onion dome
    pad(x, y, z, yaw, 13, 24, h, 2.5);
    const body = [.8, .76, .7], roofc = [.2, .34, .4];
    k.at(x, y, z, yaw, sc).box(stone, 0, -1, 0, 9.6, 2, 16).box(body, 0, 4, 0, 9, 8, 15).roof(snow, 0, 8, 0, 10.8, 4.2, 16.2).roof([.34, .3, .3], 0, 8, 0, 9.4, 3.6, 15.4)
      .box(body, 0, 11, 6.2, 5.4, 22, 5.4).box(body, 0, 22.5, 6.2, 5.9, .6, 5.9).box(body, 0, 25.6, 6.2, 4.4, 5.6, 4.4)
      .cyl(roofc, 0, 28.4, 6.2, 2.9, 1.1, 2.6, 8).cyl(roofc, 0, 30.8, 6.2, 1.1, 2.4, 1.3, 8).cyl(roofc, 0, 32, 6.2, 2.4, .9, 3.0, 8).cone(roofc, 0, 34.8, 6.2, .9, 3.4, 8)
      .box([.9, .8, .4], 0, 38.8, 6.2, .2, 1.8, .2).box([.9, .8, .4], 0, 38.5, 6.2, .9, .2, .2).box(dark, 0, 1.6, 8.95, 2.0, 3.2, .1);
    k.win([2.2, 1.7, .9], 0, 12, 8.95, 1, 2.2).win([2.2, 1.7, .9], 0, 17.4, 8.95, 1.1, 2.6).win([2.8, 2.4, 1.4], 0, 21, 8.96, 1.6, 1.6).win([2.4, 1.8, .9], 0, 25.8, 8.45, 1.4, 2.8).win([2.4, 1.8, .9], 2.25, 25.8, 6.2, 1.4, 2.8, Math.PI / 2).win([2.4, 1.8, .9], -2.25, 25.8, 6.2, 1.4, 2.8, Math.PI / 2).win([1.3, .95, .5], 0, 1.7, 9.0, 1.4, 2.8);
    for (let i = -2; i <= 2; i++) for (const sx of [-1, 1]) k.win([1.8, 1.3, .7], sx * 4.52, 4.4, i * 2.6, 1.0, 2.6, Math.PI / 2);
    const c = (lx, ly, lz) => [x + (lx * Math.cos(yaw) + lz * Math.sin(yaw)) * sc, y + ly * sc, z + (-lx * Math.sin(yaw) + lz * Math.cos(yaw)) * sc];
    for (const [lx, ly, lz, g] of [[0, 25.8, 6.2, 22], [0, 18, 9.5, 12], [0, 3, 10.5, 14], [0, 33, 6.2, 12]]) { const p = c(lx, ly, lz); lamp(p[0], p[1], p[2], g); }
    return c;
  };
  const side0 = index % 2 === 0 ? -1 : 1, side = R() < .2 ? -side0 : side0;
  const at = (zz, du, sd = side) => { const u = sd * (halfW(zz) + du), e = sd * (halfW(zz) - .2), top = gY(e, zz) - .1, low = Math.min(gY(sd * (halfW(zz) + du + 2), zz), gY(sd * (halfW(zz) + du - 2), zz)); return [cx(zz) + u, top, zz, top - low + 1.5]; };
  const kind = (index * 7 + ((R() * 3) | 0)) % 8;
  const zz = z0 - 8 - R() * (CH - 16);
  if (index === 19) {   // the church of the village: tall, lit, seen from far up the hill
    const c = at(z0 - 22, 13, -1); church(c[0], c[1], c[2], face(c[2], -1) + .08, 1.5, c[3]);
  } else if (kind <= 2) { const w = 6.4 + R() * 2.4, d = 5.4 + R() * 1.6, c = at(zz, 4.4 + R() * 1.6); house(c[0], c[1], c[2], face(zz, side) + (R() - .5) * .25, w, d, 1.0 + R() * .15, c[3]); }
  else if (kind === 3) { const c = at(zz, 4.2 + R() * 2); chapel(c[0], c[1], c[2], face(zz, side) + (R() - .5) * .2, 1.1, c[3]); }
  else if (kind === 4) { const c = at(zz, 6 + R() * 3); barn(c[0], c[1], c[2], face(zz, side) + (R() - .5) * .3, 1.0 + R() * .15, c[3]); const h = at(zz + 7, 2.4 + R() * 1.4); hayRack(h[0], h[1], h[2], pathYaw(zz + 7) + (R() - .5) * .3, h[3]); }
  else if (kind === 5) { const c = at(zz, 6 + R() * 2.5); house(c[0], c[1], c[2], face(zz, side) + (R() - .5) * .25, 7.4, 5.8, 1.1, c[3]); const m = at(zz - 8, 1.8, -side); signpost(m[0], m[1], m[2], face(zz - 8, -side), m[3]); }
  else if (kind === 6) { const h = at(zz, 2.2 + R() * 1.4); hayRack(h[0], h[1], h[2], pathYaw(zz) + (R() - .5) * .3, h[3]); const c = at(zz - 12, 5 + R() * 2.5); house(c[0], c[1], c[2], face(zz - 12, side), 6.2 + R() * 2, 5.2, 1.0, c[3]); }
  else { const c = at(zz, 2.2 + R() * 1); cross(c[0], c[1], c[2], face(zz, side), c[3]); const m = at(zz - 14, 5 + R() * 2.5, -side); house(m[0], m[1], m[2], face(zz - 14, -side) + (R() - .5) * .2, 6.8, 5.6, 1.05, m[3]); }
  // on the opposite side of every second chunk: a smaller thing, so no stretch of the run has an empty side
  if (index % 2) { const o = at(z0 - 10 - R() * (CH - 20), 2 + R() * 1.4, -side); if (R() < .5) signpost(o[0], o[1], o[2], face(o[2], -side), o[3]); else cross(o[0], o[1], o[2], face(o[2], -side), o[3]); }
  glowPoints(chunk, gl); k.done(chunk, parts, wins);
  if (smoke.length) {
    const pos = [], ph = [], sz = []; for (const [x, y, z, p, sc] of smoke) { pos.push(x, y, z); ph.push(p); sz.push(sc); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aPh', new THREE.Float32BufferAttribute(ph, 1)); g.setAttribute('aSz', new THREE.Float32BufferAttribute(sz, 1));
    const m = new THREE.Points(g, tirolSmokeMat()); m.userData.own = true; m.frustumCulled = false; chunk.group.add(m);
  }
}

/* Tirol, chase run: the view. The Kaiser limestone wall in moonlit blue, a village church with a lit onion-dome tower as the anchor, the village lights
   below it and a dark wooded ridge in front. One group, a handful of meshes, follows the camera like a backdrop. */
let tiFar = null, tiAngle = null; const _tiDir = new THREE.Vector3();
function buildTirolFar() {
  const g = new THREE.Group(), mist = new THREE.Color(0x2a356e);
  const ridge = (z, base, amp, seed, crest, body, teeth, firs) => {
    let kk = seed; const rn = () => (kk = (kk * 16807) % 2147483647, (kk - 1) / 2147483646);
    const N = firs ? 320 : 220, pos = [], col = [], idx = [], top = new THREE.Color(crest), mid = new THREE.Color(body);
    for (let i = 0; i <= N; i++) {
      const x = -700 + 1400 * i / N, a = x * .0123 + seed, b = x * .031 + seed * 2.3;
      const y = base + amp * (teeth ? .55 * Math.pow(Math.abs(Math.sin(a)), .7) + .3 * Math.pow(Math.abs(Math.sin(b)), .85) + .15 * Math.sin(x * .07 + seed) : .55 * Math.sin(a) + .3 * Math.sin(b) + .15 * Math.sin(x * .043 + seed * 4)) + (firs ? (i % 2 ? .6 + rn() * 1.8 : 0) : 0);
      for (const [yy, c] of [[y, top], [y - amp * .35, top.clone().lerp(mid, .7)], [y - amp * .9, mid], [-640, mist]]) { pos.push(x, yy, 0); col.push(c.r, c.g, c.b); }
    }
    for (let i = 0; i < N; i++) for (let r = 0; r < 3; r++) { const a = i * 4 + r, b = a + 1, d = a + 4, e = d + 1; idx.push(a, b, d, b, e, d); }
    const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); gg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); gg.setIndex(idx);
    const m = new THREE.Mesh(gg, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide })); m.position.z = z; return m;
  };
  g.add(ridge(-460, 140, 120, 5, 0xe3e6fa, 0x4b5ca0, true));      // the Kaiser wall: pale moonlit crests, blue faces
  g.add(ridge(-380, 92, 62, 17, 0x9fb0e4, 0x35458a, true));      // a lower range in front of it
  const hill = ridge(-300, 56, 22, 41, 0x40508f, 0x252f66, false); g.add(hill);   // the hill the village stands on
  { // the church: nave, tower with a lit belfry, onion dome, lantern and cross. Windows are painted bright, so it glows
    const k = propKit(), body = [.78, .74, .7], roofc = [.2, .34, .4], lit = [2.4, 1.8, 1.0], pts = [], pc = [];
    const X = 6, Y = 66, Z = -296;
    k.at(X, Y, Z, .35, 1.7).box(body, 0, 4, 0, 9, 8, 15).roof([.84, .88, .98], 0, 8, 0, 10.6, 4.2, 16).roof([.34, .3, .3], 0, 8, 0, 9, 3.4, 15.2)
      .box(body, 0, 11, 6.5, 5.4, 22, 5.4).box(body, 0, 22.5, 6.5, 5.8, .6, 5.8).box(body, 0, 25.5, 6.5, 4.4, 5.6, 4.4)
      .cyl(roofc, 0, 28.2, 6.5, 2.9, 1.1, 2.6, 8).cyl(roofc, 0, 30.6, 6.5, 1.1, 2.4, 1.3, 8).cyl(roofc, 0, 31.8, 6.5, 2.4, .9, 3.0, 8).cone(roofc, 0, 34.6, 6.5, .9, 3.4, 8)
      .box([.9, .8, .4], 0, 38.6, 6.5, .2, 1.8, .2).box([.9, .8, .4], 0, 38.3, 6.5, .9, .2, .2);
    k.win(lit, 0, 12, 9.25, 1, 2.2).win(lit, 0, 17.4, 9.25, 1.1, 2.6).win([2.6, 2.2, 1.3], 0, 21, 9.26, 1.5, 1.5);   // tower front: slits and a clock
    k.win(lit, 0, 25.6, 8.75, 1.4, 2.6).win(lit, 2.25, 25.6, 6.5, 1.4, 2.6, Math.PI / 2).win(lit, -2.25, 25.6, 6.5, 1.4, 2.6, Math.PI / 2);
    for (let i = -2; i <= 2; i++) for (const sx of [-1, 1]) k.win([2.2, 1.6, .8], sx * 4.52, 4.4, i * 2.6, 1.0, 2.4, Math.PI / 2);   // nave windows on both sides
    k.done({ group: g }); g.children.slice(-2).forEach(m => { m.material = m.material === vcMat ? new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, color: new THREE.Color().setRGB(.5, .56, .85) }) : new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, color: new THREE.Color().setRGB(.9, .8, .6) }); });
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffb56a, transparent: true, opacity: .28, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })); halo.position.set(X, Y + 22, Z + 6); halo.scale.set(120, 90, 1); g.add(halo);
    let q = 9; const rr = () => (q = (q * 16807) % 2147483647, (q - 1) / 2147483646);   // the village around its foot
    for (let i = 0; i < 160; i++) { const cl = i % 3, x = X + (cl === 0 ? -75 : cl === 1 ? -5 : 80) + (rr() - .5) * 110, w = .5 + rr() * .6; pts.push(x, Y - 4 - Math.pow(rr(), 1.6) * 20, Z + 14 + rr() * 20); const r = rr() < .8; pc.push((r ? 2.4 : 1.1) * w, (r ? 1.7 : 1.5) * w, (r ? .8 : 1.6) * w); }
    const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); pg.setAttribute('color', new THREE.Float32BufferAttribute(pc, 3));
    g.add(new THREE.Points(pg, new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false, fog: false })));
  }
  g.add(ridge(-210, 38, 10, 29, 0x2b3670, 0x1b2250, false, true));   // the near wooded ridge
  g.traverse(o => { o.frustumCulled = false; }); scene.add(g); return g;
}
function updateTirolFar(dt) {
  tiSmokeT += dt; if (tiSmokeMat) tiSmokeMat.uniforms.uT.value = tiSmokeT;
  if (LV.id === 'tirol') { const want = tiRaceTex && FREE && RACE && !CFG.n ? tiRaceTex : LEVELS.tirol.bd; if (skyline.material.map !== want) { skyline.material.map = want; skyline.material.needsUpdate = true; } }
  window.__tiBg = LV.id === 'tirol' && !!tiRaceTex && FREE && RACE && !CFG.n;   // SnowFX's own dark ridges would hang in front of the painted village: hide them then
  const show = LV.id === 'tirol' && !FREE && !PICK && state !== 'title';
  if (!show) { if (tiFar) tiFar.visible = false; return; }
  if (!tiFar) tiFar = buildTirolFar();
  tiFar.visible = true;
  camera.getWorldDirection(_tiDir);
  const pitch = Math.asin(clamp(_tiDir.y, -1, 1)), want = clamp(pitch + THREE.MathUtils.degToRad(camera.fov / 2) - .1, -.35, .5); tiAngle = tiAngle === null || state !== 'play' ? want : damp(tiAngle, want, 2.2, dt);   // the crests ride just under the top edge of the picture, whatever the slope does
  tiFar.position.set(camera.position.x * .95, camera.position.y + Math.tan(tiAngle) * 300 - 175, camera.position.z - 300);
}

/* Lofoten v3: dense set dressing close to the run. A phone held upright only sees a few metres to each side, so the things that say "Lofoten"
   stand right at the edge, every 40 m, with a light on most of them: drying racks, cabins, crates, a fire, upturned boats, rope and lanterns,
   and now and then a string of lights over the run. Own random stream (R3): the old streams are untouched. */
function lofDense(chunk, index, z0, put, ground, level, edge, fairy, fcol, parts, windows) {
  let s = (Math.abs(index * 5483 + runSalt * 19) % 2147483646) + 1; const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);
  const id = lofPart(-z0 + 20).id, k = propKit(), red = [.62, .12, .08], ochre = [.74, .5, .14], blue = [.16, .3, .52], white = [.8, .8, .76], wood = [.3, .19, .11], snow = [.88, .92, 1], rope = [.55, .45, .3];
  const gl = [], glow = (x, y, z, sc) => gl.push([x, y, z, sc]);
  const faceIn = (z, sd) => pathYaw(z) + (sd > 0 ? -Math.PI / 2 : Math.PI / 2);
  const crates = (x, y, z, yaw, n) => { k.at(x, y, z, yaw); for (let i = 0; i < n; i++) { const w = .62; k.box([.52, .4, .24], (i % 2) * .72, w / 2 + (i > 1 ? w : 0), 0, w, w, w, (i - 1) * .1); }
    k.cyl([.28, .2, .12], -.8, 0, .1, .34, .3, .8, 8).box(snow, 0, 1.28, 0, 1.0, .08, .7); };
  // 1. two drying racks on the slope a chunk, each with a lantern at one end
  for (const [dz, du, sc] of [[5 + R() * 9, 2.4 + R() * 1.0, 1.4 + R() * .25], [22 + R() * 12, 3.6 + R() * 1.6, 1.35 + R() * .3]].slice(0, 1)) {
    const z = z0 - dz, u = edge(z) + du, x = cx(z) + u, yy = ground(u, z, 3) + .2, yaw = pathYaw(z) + Math.PI / 2 + (R() - .5) * .2;
    put('hjell', x, yy, z, yaw, sc); glow(x + Math.sin(yaw) * 2.2 * sc, yy + 2.6 * sc, z + Math.cos(yaw) * 2.2 * sc, 2.0);
  }
  // 2. one small scene at the edge of the snow
  const kind = (index * 5 + ((R() * 6) | 0)) % 6, sd = 1;
  { const z = z0 - 10 - R() * (CH - 22), u = edge(z) + 1.7 + R() * .8, x = cx(z) + u, y = ground(u, z, 1.4) + .05, yaw = faceIn(z, sd);
    if (kind === 0 || id === 'vaer' && kind === 5) crates(x, y, z, yaw, 3);
    else if (kind === 1) {   // a fire ring with logs to sit on
      k.at(x, y, z, yaw); for (let i = 0; i < 9; i++) { const a = i / 9 * Math.PI * 2; k.box([.42, .42, .46], Math.cos(a) * .85, .15, Math.sin(a) * .85, .4, .3, .34, a); }
      for (const [lx, lz, ry] of [[-1.9, .2, 1.5], [1.9, -.2, 1.5], [.1, 1.9, 0]]) k.box(wood, lx, .22, lz, 1.5, .26, .28, ry).box(snow, lx, .37, lz, 1.4, .06, .24, ry);
      for (const [ox, oz] of [[0, 0], [.22, .12], [-.2, .1]]) { const fp = new THREE.Vector3(x + ox, y + .35, z + oz), o = new THREE.Sprite(flameMat), cr = new THREE.Sprite(flameCoreMat); o.position.copy(fp); cr.position.copy(fp); chunk.group.add(o, cr); if (chunk.flames) chunk.flames.push({ o, cr, p: fp, ph: R() * 9 }); }
      glow(x, y + 1.3, z, 5.2); const pool = new THREE.Mesh(poolGeo, poolMat); pool.position.set(x, y + .06, z); pool.scale.setScalar(.8); pool.userData.own = true; chunk.group.add(pool);
    }
    else if (kind === 2) { put('boatTurned', x + 1.2, ground(u + 1.2, z, 2.4) + .55, z, yaw + 1.57, 1.15); put('lager', x + 6, ground(u + 6, z, 1.4), z - 3, yaw + .3, 1.0); }
    else if (kind === 3) { for (let i = 0; i < 3; i++) { const zz = z - i * 5.6, uu = edge(zz) + 1.6; put('gjerde', cx(zz) + uu, ground(uu, zz, 3) + .05, zz, pathYaw(zz) + Math.PI / 2, 1); } put('skilt', x, y, z + 2, yaw + .4, 1.15); glow(x, y + 2.2, z + 2, 1.6); }
    else { hutKit(k, x + 4, ground(u + 4, z, 2.5) + .05, z, yaw + .12, 3.8, 2.4, 4.6, [red, ochre, blue, white][((index >> 1) + kind) % 4], true, 1.25); glow(x + 3.6, y + 3.3, z + 2.6, 3.2); }
  }
  // 3. the sea side: bollards and a lantern at the shore, crates, an upturned boat
  { const z = z0 - 6 - R() * (CH - 14), u = -(edge(z) + 1.4 + R() * 1.0), x = cx(z) + u, y = ground(u, z, 1.2) + .05, yaw = faceIn(z, -1), t = (index + 1) % 4;
    if (t === 0) crates(x, y, z, yaw, 3);
    else if (t === 1) put('boatTurned', x - .8, ground(u - .8, z, 2.2) + .55, z, pathYaw(z) + Math.PI / 2, 1.1);
    else { for (let i = 0; i < 3; i++) { const zz = z - i * 2.7, uu = -(edge(zz) + 1.2); k.at(cx(zz) + uu, ground(uu, zz, .8), zz).cyl(wood, 0, 0, 0, .13, .1, 1.0, 6).box(snow, 0, 1.0, 0, .3, .06, .3); }
      k.at(x, y, z, yaw).box(wood, 0, .9, 0, .08, 1.8, .08).box([.9, .75, .4], 0, 1.8, 0, .22, .26, .22); glow(x, y + 1.85, z, 2.6); }
  }
  // 4. every third chunk in the harbour stretches: a string of lights over the run, between two masts
  if (index % 3 === 0 && (id === 'havna' || id === 'vaer' || id === 'moloen' || id === 'spurt')) {
    const zm = z0 - 20 - R() * 6, N = 26, a = -(edge(zm) + 1.2), b = edge(zm) + 1.2, top = 6.3;
    for (const [u, dy] of [[a, 0], [b, 0]]) { const y0 = ground(u, zm, 1.0); k.at(cx(zm) + u, y0, zm).cyl(wood, 0, 0, 0, .2, .13, top + .4, 6).box(wood, 0, top + .3, 0, .08, .08, .9); }
    for (let i = 0; i <= N; i++) { const t = i / N, u = a + (b - a) * t, y = Math.min(ground(a, zm, .6), ground(b, zm, .6)) + top - .1 - (1.5 + .002 * (b - a)) * 4 * t * (1 - t) * .5; fairy.push(cx(zm) + u, y, zm); const c = FAIRY_WARM[i % 4 === 0 ? 2 + ((i / 4 + index) & 1) : i % 2 ? 1 : 0]; fcol.push(c[0], c[1], c[2]); }
  }
  // 5. a lit cabin up on the slope every other chunk
  if (id !== 'sundet' && index % 3 === 0) {
    const z = z0 - 14 - R() * (CH - 30), u = edge(z) + 5.5 + R() * 3.5, x = cx(z) + u, y = ground(u, z, 3) + .9;
    put(['rorbuRed', 'rorbuOchre', 'rorbuBlue', 'rorbuWhite'][(index >> 1) % 4], x, y, z, pathYaw(z) - Math.PI / 2 + (R() - .5) * .3, 1.1); glow(x - 3.2, y + 2.4, z, 3.6);
  }
  // 6. the sea side too: a lit cabin on stilts close to the shore, every chunk
  if (index % 3 === 1) { const z = z0 - 8 - R() * (CH - 22), u = -(edge(z) + 5.2 + R() * 1.6), x = cx(z) + u;
    put(['rorbuOchre', 'rorbuRed', 'rorbuWhite', 'rorbuBlue'][(index + 1) % 4], x, level(z) + 5.1, z, pathYaw(z) + Math.PI / 2 + (R() - .5) * .4, 1.2); glow(x + 3.4, level(z) + 7.2, z, 3.4); }
  glowPoints(chunk, gl); k.done(chunk, parts, windows);
}

class Chunk {
  constructor() {
    this.index = -99999; this.group = new THREE.Group(); scene.add(this.group);
    const geo = new THREE.BufferGeometry(); this.grid = '';
    this.terrain = new THREE.Mesh(geo, snowMat);
    this.terrain.receiveShadow = true;
    scene.add(this.terrain);
    this.colliders = []; this.ramps = []; this.lamps = []; this.dyn = []; this.trees = []; this.gates = [];
  }
  clear() {
    if (chunkMap.get(this.index) === this) chunkMap.delete(this.index);
    if (this.trees && this.trees.length) treesDirty = true; this.trees = [];
    for (const ch of [...this.group.children]) {
      this.group.remove(ch);
      if (ch.userData.own) ch.geometry.dispose();
    }
    this.colliders.length = 0; this.gates.length = 0; this.ramps.length = 0; this.lamps.length = 0; this.ices = []; this.flames = [];
  }
  /* the snow surface. Visual only: everything in the game stands on gY(). */
  buildTerrain() {
    const fxT = GFX && GFX.on, [COLS, ROWS] = fxT ? TERR[GFX.terr()] : TERR[0], index = this.index, z0 = -index * CH, key = COLS + 'x' + ROWS;
    const tg = this.terrain.geometry, nv = (COLS + 1) * (ROWS + 1);
    if (this.grid !== key) {
      this.grid = key;
      for (const [n, k] of [['position', 3], ['color', 3], ['uv', 2], ['normal', 3], ['aSn', 3]]) tg.setAttribute(n, new THREE.BufferAttribute(new Float32Array(nv * k), k));
      const idx = [];
      for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) { const a = r * (COLS + 1) + c, b = a + 1, d = a + COLS + 1, e = d + 1; idx.push(a, b, d, b, e, d); }
      tg.setIndex(idx); tg.dispose();
    }
    const pos = tg.attributes.position.array, col = tg.attributes.color.array, uv = tg.attributes.uv.array, sn = tg.attributes.aSn.array, nor = tg.attributes.normal.array, tirol = LV.id === 'tirol';
    const uAt = c => { const tc = -1 + 2 * c / COLS; let u = Math.sign(tc) * TW * Math.abs(tc) ** 1.7; if (tirol && Math.abs(u) > 30) u = Math.sign(u) * (30 + (Math.abs(u) - 30) * 11); else if (fxT && !tirol && Math.abs(u) > 30) u = Math.sign(u) * (30 + (Math.abs(u) - 30) * 5.2); return u; };   // denser near the path (halfpipe walls, creek banks)
    let i = 0;
    for (let r = 0; r <= ROWS; r++) {
      const z = z0 - r * (CH / ROWS), c0 = cx(z), hw = halfW(z);
      for (let c = 0; c <= COLS; c++, i++) {
        const u = uAt(c), n = hash(Math.round(u * 10), Math.round(z * 10)), sh = spH(u, z, true);
        const lump = !PICK && Math.abs(u) > 9.5 ? (hash(u * .7, z * .3) - .5) * 1.1 : 0;
        pos[i * 3] = c0 + u; pos[i * 3 + 1] = fxT ? drawnY(u, z, hw, sh) : gYT(u, z) + lump; pos[i * 3 + 2] = z;
        const onPath = Math.abs(u) < hw + 1;
        const k = onPath ? .95 + n * .05 : .86 + n * .08, ice = Math.max(clamp((-sh - .8) / 1.4, 0, 1), spBobIce(u, z), zmIce(u, z));   // frozen creek, bob channel, Riffelsee: blue ice
        const bf = FREE ? freeBumps(u, z) : 0, bs = FREE ? freeBumps(u, z - 1.6) - bf : 0, bt = 1 + clamp(bf * .1, -.14, .15) - clamp(bs * .3, -.1, .3);   // bright tops, shaded faces towards you, dark hollows
        const road = LV.id === 'trollstigen' && !PICK && Math.abs(u) < hw - .2 ? (Math.abs(Math.abs(u) - hw * .42) < .5 ? .5 : .63) : 1;   // packed road with two worn wheel tracks
        col[i * 3] = k * (onPath ? .93 : .88) * (1 - ice * .45) * bt; col[i * 3 + 1] = k * (onPath ? .95 : .92) * (1 - ice * .2) * (1 - (1 - bt) * .85); col[i * 3 + 2] = k * (1 - (1 - bt) * .5);
        if (road < 1) { col[i * 3] *= road * .96; col[i * 3 + 1] *= road; col[i * 3 + 2] *= road * 1.05; }
        uv[i * 2] = (clamp(u, -TW, TW) + TW) / (2 * TW); uv[i * 2 + 1] = z / 16;
        sn[i * 3] = u; sn[i * 3 + 1] = hw; sn[i * 3 + 2] = ice;
      }
    }
    for (const k in tg.attributes) tg.attributes[k].needsUpdate = true;
    if (fxT) {     // normals from the same function past the edges too: no seams between chunks
      const dz = CH / ROWS, W2 = COLS + 1, e = new Float32Array(W2 * 2);
      for (let k = 0; k < 2; k++) { const z = k ? z0 - CH - dz : z0 + dz, hw = halfW(z); for (let c = 0; c <= COLS; c++) { const u = uAt(c); e[k * W2 + c] = terrH(u, z) + window.SNOWFX.drift(u, z, hw, spH(u, z, true)); } }
      const cB = cx(z0 + dz), cE = cx(z0 - CH - dz);
      i = 0;
      for (let r = 0; r <= ROWS; r++) for (let c = 0; c <= COLS; c++, i++) {
        const cl = c > 0 ? i - 1 : i, cr = c < COLS ? i + 1 : i; const dux = pos[cr * 3] - pos[cl * 3], duy = pos[cr * 3 + 1] - pos[cl * 3 + 1];
        const yb = r > 0 ? pos[(i - W2) * 3 + 1] : e[c], xb = r > 0 ? pos[(i - W2) * 3] : cB + (pos[i * 3] - cx(z0)), ya = r < ROWS ? pos[(i + W2) * 3 + 1] : e[W2 + c], xa = r < ROWS ? pos[(i + W2) * 3] : cE + (pos[i * 3] - cx(z0 - CH));
        const vx = xb - xa, vy = yb - ya, vz = 2 * dz;      // +z direction
        let nx = vy * 0 - vz * duy, ny = vz * dux, nz = vx * duy - vy * dux; nx = vy * 0 - vz * duy; const l = Math.hypot(nx, ny, nz) || 1; nor[i * 3] = nx / l; nor[i * 3 + 1] = ny / l; nor[i * 3 + 2] = nz / l;
      }
    } else tg.computeVertexNormals();
    tg.computeBoundingSphere();
  }
  build(index) {
    this.clear();
    this.index = index; chunkMap.set(index, this);
    let s = (Math.abs(index * 7919 + runSalt) % 2147483646) + 1;
    const R = () => (s = (s * 16807) % 2147483647, (s - 1) / 2147483646);
    const z0 = -index * CH;
    this.buildTerrain();
    if (PICK) {   // choosing a player: open snow where they ride, with fir woods framing it well outside them, so nobody is ever hidden
      pickWoods(this, z0, R);
      if (GFX) GFX.world.chunk(this, chunks.indexOf(this), { rows: [], houses: [], bare: true }); return;
    }

    const logs = [];   // things you jump over keep their own mesh (vcMat: little snow on them), so they stand out against the snow
    const hparts = [], houses = [], aparts = [];   // houses get their own mesh (brick and planks); aparts = the Blender-built facades
    const archHouse = (v, HM) => {      // places one facade house, with its string of lights and chimney
      aparts.push(v.geo.clone().applyMatrix4(HM));
      v.eave.forEach((p, i) => { const q = new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(HM); fairy.push(q.x, q.y, q.z); const c = FAIRY[i % FAIRY.length]; fcol.push(c.r, c.g, c.b); });
      houses.push({ m: HM, kind: 'arch', chim: v.chim });
    };
    const parts = [];
    const add = (proto, u, z, ry = 0, sc = 1, h = 0) => { const g = proto.clone(); xf(g, cx(z) + u, gY(u, z) + h, z, 0, ry, 0, sc); parts.push(g); };
    const addTree = (k, u, z, ry, sc, sy = sc, h = -.25) => {   // GLB tree instance
      let gy = gY(u, z);   // on the themed courses the valley sides are shaped differently from the riding ground: stand the tree on what you see
      if (LV.theme && GFX && GFX.on && Math.abs(u) > halfW(z) + 1.5) { const r = .45 * sc; gy = Math.min(drawnY(u, z), drawnY(u - r, z), drawnY(u + r, z), drawnY(u, z - r), drawnY(u, z + r)); }   // the lowest corner under the trunk, so no side hangs free
      _M.compose(_V.set(cx(z) + u, gy + h, z), _Q.setFromEuler(_E.set(0, ry, 0)), _S.set(sc, sy, sc));
      if (Math.abs(u) > halfW(z) + TREE_FAR && TREES.kinds[k + 'Far']) k += 'Far';
      this.trees.push({ k, m: _M.clone() }); treesDirty = true;
    };
    const fairy = [], fcol = [];

    // ---- fence (both sides)
    for (const side of [-1, 1]) {
      for (let z = z0; z > z0 - CH + .01; z -= 4) {
        if (flMode() || tsMode() || zmMode() || dlMode()) continue;   // Fløyen and Trollstigen have stone walls where they belong
        if (R() < .12 || (isLofoten() && side < 0)) continue;
        const z2 = z - 4, u = side * (halfW(z) + 1.8), u2 = side * (halfW(z2) + 1.8);
        add(postProto, u, z, 0, 1, -.05);
        const p1 = wpos(u, z), p2 = wpos(u2, z2);
        _M.lookAt(p1, p2, UP); _Q.setFromRotationMatrix(_M);
        const len = p1.distanceTo(p2);
        for (const hh of [.55, .98]) {
          const g = railProto.clone();
          _M.compose(_V.copy(p1).add(p2).multiplyScalar(.5).add(new THREE.Vector3(0, hh, 0)), _Q, _S.set(1, 1, len));
          parts.push(g.applyMatrix4(_M));
        }
      }
    }
    // ---- lamps
    for (let k = 0; k < 2; k++) {
      const side = ((index + k) % 2) ? 1 : -1, z = z0 - 6 - k * 20, u = side * (halfW(z) + .8);
      if (flMode() && Math.abs(-z - FL_BRIDGE) < 12) continue;
      if (tsMode() && (tsNearBridge(-z, 30) || tsWall(-z) * side > .35 || tsBendy(-z, 4))) continue;
      add(LV.id === 'tirol' || LV.id === 'floyen' || LV.id === 'niseko' || LV.id === 'grindelwald' || LV.id === 'zermatt' || LV.id === 'dolomittene' ? PROTO.lampWood : PROTO.lamp, u, z, 0, 1, -.05);
      const bulb = wpos(u, z, 4.05);
      const sp = new THREE.Sprite(lampGlowMat); sp.position.copy(bulb); sp.scale.setScalar(3.6); this.group.add(sp);
      const core = new THREE.Sprite(lampCoreMat); core.position.copy(bulb); core.scale.setScalar(.9); this.group.add(core);
      const cone = new THREE.Mesh(coneGeo, coneMat); cone.position.copy(bulb); cone.position.y -= .1; cone.renderOrder = 2; this.group.add(cone);
      const pool = new THREE.Mesh(poolGeo, poolMat); wpos(side * (halfW(z) - 1.4), z, .12, pool.position);
      pool.rotation.set(-Math.atan((cy(z + .5) - cy(z - .5))), pathYaw(z), 0, 'YXZ'); this.group.add(pool);
      this.lamps.push(bulb);
    }
    if (LV.id === 'tirol') for (let zt = z0 - 1; zt > z0 - CH; zt -= 10) for (const side of [-1, 1]) {
      const u = side * (halfW(zt) + .4); add(torchProto, u, zt, 0, 1, -.05);
      const fp = wpos(u, zt, 2.15); fp.torch = true; this.lamps.push(fp);
      const o = new THREE.Sprite(flameMat), cr = new THREE.Sprite(flameCoreMat); o.position.copy(fp); cr.position.copy(fp);
      this.group.add(o, cr); this.flames.push({ o, cr, p: fp, ph: Math.random() * 9 });
    }
    // ---- benches
    if (R() < .55 && !flMode() && !tsMode() && !zmMode() && !dlMode()) { const side = R() < .5 ? -1 : 1, z = z0 - 12 - R() * 16; add(PROTO.bench, side * (halfW(z) + 1.3), z, pathYaw(z) + (side < 0 ? Math.PI / 2 : -Math.PI / 2)); }
    // ---- brownstone rows with lit windows, wreaths and eave lights
    const rows = [], wins = [];
    for (const side of [-1, 1]) {
      if (LV.id !== 'park' || R() > .5 || zoneW(z0 - CH / 2) > .05 || (FREE && (nearHeng(-z0 + 8) || nearHeng(-z0 + 30)))) continue;
      const n = 2 + (R() < .5 ? 1 : 0), zs = z0 - 4 - R() * 8;
      rows.push({ side, z0: zs + 4, z1: zs - n * 7 - 4, all: true });
      for (let k = 0; k < n; k++) {
        const z = zs - k * 7.05, uc = side * (18.6 + FW()), base = gY(side * (15.6 + FW()), z) - .25;
        _M.compose(_V.set(cx(z) + uc, base, z), _Q.setFromEuler(_E.set(0, pathYaw(z) + (side > 0 ? -Math.PI / 2 : Math.PI / 2), 0)), _S.set(1, 1, 1));
        const HM = _M.clone();
        const pick = (R() * 3) | 0, av = ARCH && ARCH.park[(pick * 2 + (Math.abs(index + k) % 2)) % ARCH.park.length];   // no extra R() calls: the course stays the same
        if (av) { if (window.SNOWFX) HM.elements[13] += window.SNOWFX.drift(side * (15.4 + FW()), z, halfW(z), 0) * .85; archHouse(av, HM); } else { hparts.push(PROTO.house[pick].clone().applyMatrix4(HM)); houses.push({ m: HM, kind: 'house' }); }
        for (const [x, y] of WIN_POS) {
          const lit = R() < .72, c = WIN_LIT[(R() * WIN_LIT.length) | 0], dim = .7 + R() * .5;
          const g = paintRGB(new THREE.PlaneGeometry(.95, 1.5).translate(x, y, 3.03), lit ? c[0] * dim : .05, lit ? c[1] * dim : .07, lit ? c[2] * dim : .14);
          if (!av) wins.push(g.applyMatrix4(HM)); else g.dispose();
        }
        if (!av) for (let x = -3.3; x <= 3.31; x += .3) { // eave fairy lights with a little sag
          const v = new THREE.Vector3(x, 9.85 - Math.abs(Math.sin(x * 1.4)) * .18, 3.3).applyMatrix4(HM);
          fairy.push(v.x, v.y, v.z); const c = FAIRY[(Math.round(x * 10 / 3) + 50) % FAIRY.length]; fcol.push(c.r, c.g, c.b);
        }
      }
    }
    if (LV.id === 'tirol') {
      const village = vfac(z0 - CH / 2) > .45;
      for (const side of [-1, 1]) {
        if ((!village && R() > .22) || zoneW(z0 - CH / 2) > .05 || (FREE && (nearHeng(-z0 + 8) || nearHeng(-z0 + 30)))) continue;
        const n = village ? 3 + ((R() * 2) | 0) : 1;
        rows.push({ side, z0: z0 + 2, z1: z0 - CH - 2, all: village });
        for (let k = 0; k < n; k++) {
          const z = village ? z0 - 5 - k * (CH - 10) / Math.max(1, n - 1) + (R() - .5) * 3 : z0 - 8 - R() * (CH - 16);
          const u = side * ((village ? 13.6 + R() * 8 : 17 + R() * 10) + FW()), church = village && k === 1 && R() < .35;
          const base = gY(u, z) - .3, yaw = pathYaw(z) + (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (R() - .5) * (village ? .2 : .5);
          _M.compose(_V.set(cx(z) + u, base, z), _Q.setFromEuler(_E.set(0, yaw, 0)), _S.set(1, 1, 1));
          const HM = _M.clone();
          const pick = church ? 0 : (R() * 3) | 0, av = !church && ARCH && ARCH.tirol[pick % ARCH.tirol.length];
          if (av) archHouse(av, HM);
          else if (church && !PROTO.church.attributes.aB) { parts.push(PROTO.church.clone().applyMatrix4(HM)); houses.push({ m: HM, kind: 'church' }); }
          else { hparts.push((church ? PROTO.church : PROTO.chalet[pick]).clone().applyMatrix4(HM)); houses.push({ m: HM, kind: church ? 'church' : 'chalet' }); }
          for (const [x, y, w, h, clock] of church ? CHURCH_WIN : CHALET_WIN) {
            const lit = clock || R() < .78, c = clock ? [2.6, 2.3, 1.6] : WIN_LIT[(R() * WIN_LIT.length) | 0], dim = .7 + R() * .5;
            if (!av) wins.push(paintRGB(new THREE.PlaneGeometry(w, h).translate(x, y, church ? 2.83 : 3.03), lit ? c[0] * dim : .05, lit ? c[1] * dim : .07, lit ? c[2] * dim : .14).applyMatrix4(HM));
          }
          if (!church && !av) for (let t = 0; t <= 1.001; t += .045) for (const sd of [-1, 1]) {
            const v = new THREE.Vector3(sd * 4.1 * (1 - t), 4.95 + 2.6 * t - Math.abs(Math.sin(t * 9)) * .12, 4.0).applyMatrix4(HM);
            fairy.push(v.x, v.y, v.z); const c = FAIRY[(Math.round(t * 22) + (sd > 0 ? 2 : 0)) % FAIRY.length]; fcol.push(c.r, c.g, c.b);
          }
        }
      }
    }
    if (LV.id === 'tirol' && vfac(z0 - CH / 2) <= .45 && index >= 1) {   // the start of Tirol and the stretches between the village shelves: a lived-in village edge, from its own random stream so the rest of the scenery is untouched
      let vs = (Math.abs(index * 6151 + 99) % 2147483646) + 1; const R = () => (vs = (vs * 16807) % 2147483647, (vs - 1) / 2147483646); const village = true;
      for (const side of [-1, 1]) {
        if (rows.some(rw => rw.side === side) || R() < .22 || zoneW(z0 - CH / 2) > .05 || (FREE && (nearHeng(-z0 + 8) || nearHeng(-z0 + 30)))) continue;
        const n = 2 + ((R() * 2) | 0);
        rows.push({ side, z0: z0 + 2, z1: z0 - CH - 2, all: village });
        for (let k = 0; k < n; k++) {
          const z = village ? z0 - 5 - k * (CH - 10) / Math.max(1, n - 1) + (R() - .5) * 3 : z0 - 8 - R() * (CH - 16);
          const u = side * ((village ? 13.6 + R() * 8 : 17 + R() * 10) + FW()), church = k === 1 && R() < .1;
          const base = gY(u, z) - .3, yaw = pathYaw(z) + (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (R() - .5) * (village ? .2 : .5);
          _M.compose(_V.set(cx(z) + u, base, z), _Q.setFromEuler(_E.set(0, yaw, 0)), _S.set(1, 1, 1));
          const HM = _M.clone();
          const pick = church ? 0 : (R() * 3) | 0, av = !church && ARCH && ARCH.tirol[pick % ARCH.tirol.length];
          if (av) archHouse(av, HM);
          else if (church && !PROTO.church.attributes.aB) { parts.push(PROTO.church.clone().applyMatrix4(HM)); houses.push({ m: HM, kind: 'church' }); }
          else { hparts.push((church ? PROTO.church : PROTO.chalet[pick]).clone().applyMatrix4(HM)); houses.push({ m: HM, kind: church ? 'church' : 'chalet' }); }
          for (const [x, y, w, h, clock] of church ? CHURCH_WIN : CHALET_WIN) {
            const lit = clock || R() < .78, c = clock ? [2.6, 2.3, 1.6] : WIN_LIT[(R() * WIN_LIT.length) | 0], dim = .7 + R() * .5;
            if (!av) wins.push(paintRGB(new THREE.PlaneGeometry(w, h).translate(x, y, church ? 2.83 : 3.03), lit ? c[0] * dim : .05, lit ? c[1] * dim : .07, lit ? c[2] * dim : .14).applyMatrix4(HM));
          }
          if (!church && !av) for (let t = 0; t <= 1.001; t += .045) for (const sd of [-1, 1]) {
            const v = new THREE.Vector3(sd * 4.1 * (1 - t), 4.95 + 2.6 * t - Math.abs(Math.sin(t * 9)) * .12, 4.0).applyMatrix4(HM);
            fairy.push(v.x, v.y, v.z); const c = FAIRY[(Math.round(t * 22) + (sd > 0 ? 2 : 0)) % FAIRY.length]; fcol.push(c.r, c.g, c.b);
          }
        }
      }
    }
    if (isLofoten()) lofotenChunk(this, index, z0, parts, fairy, fcol);
    if (LV.id === 'tirol' && !FREE) tirolChunk(this, index, z0, fairy, fcol, parts, wins);
    if (LV.id === 'tirol' && FREE && RACE && !CFG.n) tirolRace(this, index, z0, fairy, fcol, parts, wins);
    if (hoppMode()) hoppChunk(this, index, z0, parts);
    if (flMode()) floyenChunk(this, index, z0, parts, fairy, fcol, archHouse);
    if (zmMode()) zermattChunk(this, index, z0, fairy, fcol);
    if (gwMode()) grindelwaldChunk(this, index, z0, fairy, fcol);
    if (niMode()) nisekoChunk(this, index, z0, fairy, fcol);
    if (dlMode()) dolomitteneChunk(this, index, z0, fairy, fcol);
    if (tsMode()) tsChunk(this, index, z0, fairy, fcol);
    if (freeOnly()) freeChunk(this, index, z0, fairy, fcol, archHouse);
    if (wins.length) { const wm = new THREE.Mesh(merge(wins), winMat); wm.userData.own = true; this.group.add(wm); wins.forEach(w => w.dispose()); }
    // ---- old stone bridge across the path: over the gorges, and now and then in the park
    let bridgeZ = null;
    if (BRIDGE.geo && !FREE && LV.id === 'park' && index >= 2 && !rows.length) {
      const bz = z0 - CH / 2, inZone = zoneW(bz) > .6;
      if ((inZone && (index % 3 === 0 || R() < .35)) || (!inZone && zoneW(bz) < .02 && R() < .1)) {
        const m = new THREE.Mesh(BRIDGE.geo, BRIDGE.mat); m.castShadow = m.receiveShadow = true;
        m.position.set(cx(bz), cy(bz) - .25, bz); m.rotation.y = pathYaw(bz); m.scale.setScalar(BRIDGE.sc);
        this.group.add(m); bridgeZ = bz;
        const toW = (x, y) => new THREE.Vector3(x * BRIDGE.sc, y * BRIDGE.sc, 0).applyEuler(m.rotation).add(m.position);
        for (const x of [-9.5, 9.5]) {                                     // lanterns on the parapet
          const p2 = toW(x, 16.9); const sp = new THREE.Sprite(lampGlowMat); sp.position.copy(p2); sp.scale.setScalar(3); this.group.add(sp);
          const cr = new THREE.Sprite(lampCoreMat); cr.position.copy(p2); cr.scale.setScalar(.7); this.group.add(cr); this.lamps.push(p2.clone().setY(p2.y - 2));
        }
        for (let k = 0; k <= 46; k++) {                                     // fairy lights following the arch
          const t = k / 46, x = -11.3 + t * 22.6, y = 12.6 * Math.sqrt(Math.max(0, 1 - (x / 11.6) ** 2)) - .35 - Math.abs(Math.sin(k * 1.3)) * .25;
          if (y < 1.5) continue;
          const v = toW(x, y); v.addScaledVector(new THREE.Vector3(0, 0, 1).applyEuler(m.rotation), 2.25 * BRIDGE.sc);
          fairy.push(v.x, v.y, v.z); const c = FAIRY[k % FAIRY.length]; fcol.push(c.r, c.g, c.b);
        }
      }
    }
    const nearBridge = z => bridgeZ !== null && Math.abs(z - bridgeZ) < 5;
    // ---- trees on banks
    const ntrees = dlMode() ? 0 : niMode() ? ({ n_hirafu: 0, n_green: 6, n_birk1: 8, n_birk2: 8, n_konayuki: 8, n_pudder: 6, n_boyoso: 6, n_kogen: 10, n_kogen2: 10, n_boyo: 4 })[niPart(-z0 + 20).id] : gwMode() ? ({ g_faulhorn: 0, g_bachlager: 4, g_waldspitz: 14, g_svingene: 24, g_nodhalten: 16, g_granskogen: 36, g_plataet: 24, g_bort: 14, g_chapf: 30, g_milchbach: 10 })[gwPart(-z0 + 20).id] : zmMode() ? ({ z_topp: 0, z_rygg: 0, z_sjo: 0, z_stup: 4, z_lerk: 34, z_alp: 10, z_findeln: 12, z_skog: 40, z_by: 6, z_marked: 0 })[zmPart(-z0 + 20).id] : tsMode() ? ({ ts_plata: 3, ts_ovre: 2, ts_hyller: 3, ts_foss: 0, ts_heng: 4, ts_nedre: 5, ts_skog: 30, ts_dal: 22 })[tsPart(-z0 + 20).id] : flMode() ? ({ f_start: 12, f_utsikt: 16, f_gran: 46, f_stein: 30, f_sving: 38, f_eventyr: 42, f_hus: 3, f_marked: 0 })[flPart(-z0 + 20).id] : LV.id === 'tirol' ? 30 : isLofoten() ? 9 : 15;
    if (LV.id === 'tirol' && R() < .55) { // a hamlet glowing far below in the valley
      const side = R() < .5 ? -1 : 1, uc = side * (60 + R() * 60), zc = z0 - R() * CH;
      for (let j = 0; j < 26; j++) {
        const v = wpos(uc + (R() - .5) * 16, zc + (R() - .5) * 14, .8 + R() * 3);
        fairy.push(v.x, v.y, v.z); const c = WIN_LIT[j % WIN_LIT.length]; fcol.push(c[0] * .45, c[1] * .45, c[2] * .45);
      }
    }
    for (let k = 0; k < ntrees; k++) {
      const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, u = side * (halfW(z) + 3 + Math.pow(R(), .8) * (LV.id === 'tirol' ? 48 : 26));
      if (tsMode() && (tsNearBridge(-z, 34) || tsWall(-z) * side > .2 || Math.abs(u) > halfW(z) + 11 || tsBendy(-z, 6) || -z > RACE_LEN + 55)) continue;   // no wood across the next stretch of road
      if (flMode() && (-z > 1196 || Math.abs(-z - FL_BRIDGE) < 11 || (side < 0 && flOpen(-z) > .2) || (side > 0 && -z < 430 && Math.abs(u) < halfW(z) + 13))) continue;
      if (zmMode() && (-z > 1780 || (side < 0 && zmOpen(-z) > .2) || (side > 0 && -z < ZM_RAIL && Math.abs(u) < halfW(z) + 13))) continue;
      if (niMode() && (-z > 1990 || (side < 0 && Math.abs(u) < halfW(z) + 30 && (Math.abs(-z - NI_BOYOSO) < 32 || Math.abs(-z - NI_ONSEN) < 30 || -z < 110)))) continue;
      if (gwMode() && (-z > 1990 || (side > 0 && gwOpen(-z) > .2) || (side < 0 && -z > 1370 && -z < 1500 && Math.abs(u) < halfW(z) + 27))) continue;
      if (nearBridge(z) || (isLofoten() && side < 0) || (hoppMode() && hoppStands(-z) && Math.abs(u) < halfW(z) + 14)) continue;
      if (rows.some(rw => rw.side === side && Math.abs(u) > 12.5 + FW() && Math.abs(u) < (rw.all ? 27 : 25) + FW() && z < rw.z0 && z > rw.z1 && (rw.all || Math.abs(Math.abs(u) - 22 - FW()) < 6))) continue;
      if (R() < (LV.id === 'tirol' ? .9 : .62)) {
        const v = (R() * 3) | 0, sc = .85 + R() * .75;
        if (TREES.ok) { const big = v !== 0, k = big ? .92 : 1.04; addTree(big ? 'big' : 'mid', u, z, R() * 6, sc * k, sc * k * (LV.id === 'tirol' ? 1.22 : 1)); }
        else add(LV.id === 'tirol' ? PROTO.spruce[v % 2] : PROTO.conifer[v], u, z, R() * 6, sc, -.2);
        if (Math.abs(u) < 17 && R() < .35) {
          const base = wpos(u, z, -.2);
          for (let j = 0; j < 30; j++) {
            const t = j / 30, y = (1.3 + t * 3.6) * sc, rr = (2.0 - t * 1.75) * sc * .92, a = j * 1.15;
            fairy.push(base.x + Math.cos(a) * rr, base.y + y, base.z + Math.sin(a) * rr);
            const c = FAIRY[(j + k) % FAIRY.length]; fcol.push(c.r, c.g, c.b);
          }
        }
      } else if (TREES.ok) { const sc = 2.4 + R() * 1.4; addTree('bush', u, z, R() * 6, sc, sc * (1 + R() * .25), -.2); }
      else add(PROTO.bare[(R() * 3) | 0], u, z, R() * 6, .8 + R() * .6, -.2);
    }
    if (TREES.ok) for (let k = 0; k < 7; k++) { // little bare saplings and bushes by the fence
      const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, u = side * (halfW(z) + 2.3 + R() * 4.5), sc = .8 + R() * .9;
      if (!(tsMode() && (tsNearBridge(-z, 34) || Math.abs(tsWall(-z)) > .3 || tsBendy(-z, 6))) && !(isLofoten() && side < 0) && !(zmMode() && ((side < 0 && zmOpen(-z) > .2) || -z < 560 || -z > 1780)) && !(niMode() && (-z < 60 || -z > 1990)) && !(gwMode() && (-z < 300 || -z > 1990 || (side > 0 && gwOpen(-z) > .2))) && !dlMode() && !(flMode() && (-z > 1190 || Math.abs(-z - FL_BRIDGE) < 11 || (side > 0 && -z < 430))) && !(hoppMode() && hoppStands(-z)) && !nearBridge(z) && !rows.some(rw => rw.side === side && z < rw.z0 && z > rw.z1)) addTree('bush', u, z, R() * 6, sc, sc * (1 + R() * .5), -.1);
    }
    if (R() < .3 && !isLofoten() && !flMode() && !tsMode()) { const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, u = side * (halfW(z) + 3.4 + R() * 4);
      if (TREES.kinds.snowman) addTree('snowman', u, z, pathYaw(z) + side * .5, 2.5, 2.5, -.15); else add(PROTO.snowman, u, z, pathYaw(z0) + side * .6); }
    if (TREES.kinds.stag && !tsMode() && !isLofoten() && !zmMode() && !dlMode() && !(flMode() && -z0 > 1150) && R() < (LV.id === 'tirol' ? .38 : .16)) {   // a stag watching from the edge of the forest
      const side = R() < .5 ? -1 : 1, z = z0 - R() * CH, u = side * (halfW(z) + 4 + R() * 9), sc = 2.0 + R() * .4;
      if (!nearBridge(z) && !rows.some(rw => rw.side === side && z < rw.z0 + 4 && z > rw.z1 - 4)) addTree('stag', u, z, pathYaw(z) + (side > 0 ? -Math.PI / 2 : Math.PI / 2) + (R() - .5) * 1.2, sc, sc, -.1);
    }

    // ---- gameplay: ramps, obstacles, pins, pickups
    const d = Math.max(0, index);
    const diff = FREE ? .3 : clamp(d / 35, 0, 1);
    const busy = []; // z ranges occupied
    const free = (z, u, rz = 7, ru = 3) => busy.every(b => Math.abs(b.z - z) > rz || Math.abs(b.u - u) > ru);
    const part = FREE ? stretchAt(-z0 + 20).id : '';
    if (!PICK && !CTRL.lanes && d >= 1 && !hoppMode() && !flMode() && !tsMode() && !zmMode() && !dlMode() && !niMode() && !gwMode() && R() < (FREE ? { start: .5, skog: .25, hopp: 1, vidda: .35, slalam: .15, havna: .35, sundet: 0, skjaer: 0, bratta: .45, vaer: 0, moloen: 0, spurt: 1 }[part] : .36) && zoneW(z0 - CH / 2) < .02 && !(FREE && (nearHeng(-z0 + 22) || nearHeng(-z0 + 30)))) {
      const rz = FREE ? z0 - 22 - R() * 3 : z0 - 12 - R() * 16, ru = FREE ? freeLine(rz) : (R() - .5) * 7, W = 4.6, L = 6, H = FREE ? 1.25 : 0.95;
      this.ramps.push({ z: rz, u: ru, w: W, L, H });
      parts.push(rampGeo(ru, rz, W, L, H));
      add(flagProto, ru - W / 2 - .2, rz + L / 2); add(flagProto, ru + W / 2 + .2, rz + L / 2);
      busy.push({ z: rz, u: ru, big: 1 }); busy.push({ z: rz - 8, u: ru });
    }
    const glows = [];
    if (CTRL.lanes) {
      const obs = genGet(GEN, index);
      for (const rp of obs.ramps) {
        const ru = laneU(rp.lane, rp.z), W = rp.w, L = rp.L, H = rp.H, rz = rp.z;
        this.ramps.push({ z: rz, u: ru, w: W, L, H });
        parts.push(rampGeo(ru, rz, W, L, H));
        add(flagProto, ru - W / 2 - .2, rz + L / 2); add(flagProto, ru + W / 2 + .2, rz + L / 2);
        busy.push({ z: rz, u: ru, big: 1 }); busy.push({ z: rz - 8, u: ru });
      }
      for (const row of obs.rows) {
        const z = row.z, pat = row.pat, lw = laneW(z);
        for (const it of row.items) {
          const uc = laneU(it.lane, z);
          if (it.sub === 'groomer') spawnGroomer(uc, z, it.lane, difficultyOn && it.moving, it.gv);
          else if (it.sub === 'machine') spawnMachine(z - PHYS.machineLen / 2, it.lane, it.ramp, it.cont, it.gap, it.rampRun, it.runEnd);
          else if (it.sub === 'team') { if (difficultyOn) spawnTeam(it.lane, z - rTravel(), it.intro); }   // starts further ahead, meets you at the row
          else if (it.sub === 'tree') { if (TREES.ok) addTree('small', uc, z, R() * 6, 1, 1, -.1); else add(PROTO.conifer[(R() * 3) | 0], uc, z, R() * 6, .5); this.colliders.push({ z, u: uc, r: 1.0, w: .95, hgt: 9, block: true, kind: 'gran' }); }
          else if (it.sub === 'stag' && TREES.kinds.stag) { addTree('stag', uc, z, pathYaw(z) + (R() < .5 ? 1 : -1) * Math.PI / 2, 2.1, 2.1, -.05); this.colliders.push({ z, u: uc, r: .8, w: .95, hgt: 9, block: true, kind: 'hjort (står)' }); }
          else { if (TREES.kinds.snowman) addTree('snowman', uc, z, pathYaw(z) + (R() - .5) * .5, 2.4, 2.4, -.1); else add(PROTO.snowman, uc, z, pathYaw(z) + (R() - .5) * .6, .9); this.colliders.push({ z, u: uc, r: .8, w: .9, hgt: 9, block: true, kind: 'snømann' }); }
        }
        // merge neighbouring L/H lanes into one long log / banner
        for (let l = 0; l < 3;) {
          const ch = pat[l]; let e = l; while (e + 1 < 3 && pat[e + 1] === ch && ch !== 'B' && ch !== '.') e++;
          const uc = ((l + e) / 2 - 1) * lw, hw = (e - l + 1) * lw / 2;
          if (ch === 'L') {
            const g = logProto.clone(); xf(g, cx(z) + uc, gY(uc, z), z, 0, pathYaw(z), 0, hw * 2 / 5.3, 1, 1); logs.push(g);
            this.colliders.push({ z, u: uc, r: .55, w: hw - .1, hgt: .9, log: true, kind: 'tømmerstokk' });
          } else if (ch === 'H') {
            const g = makeBanner(hw - .05); xf(g, cx(z) + uc, gY(uc, z) - .05, z, 0, pathYaw(z), 0, 1); parts.push(g);
            for (let x = -hw + .3; x < hw - .2; x += .38) { const v2 = wpos(uc + x, z, 2.12 - Math.abs(Math.sin(x * 1.7)) * .05); fairy.push(v2.x, v2.y, v2.z); const c = FAIRY[(((Math.round(x * 3) + 9) % FAIRY.length) + FAIRY.length) % FAIRY.length]; fcol.push(c.r, c.g, c.b); }
            this.colliders.push({ z, u: uc, r: .35, w: hw - .1, hgt: 99, duck: true, kind: 'julebanner' });
          }
          l = e + 1;
        }
        busy.push({ z, u: 0, big: 1, row: pat });
      }
      if (difficultyOn) {
        for (const c of obs.coins) spawnCoin(laneU(c.lane, c.z), c.z, c.h);
        for (const pk of obs.pickups) { spawnPickup(pk.type, laneU(pk.lane, pk.z), pk.z); busy.push({ z: pk.z, u: laneU(pk.lane, pk.z) }); }
        for (const pd of obs.pads) spawnPad(pd.lane, pd.z);
      }
    }
    if (RACE && index === RACE_LEN / CH) {   // the finish: two tall poles, lights across and a chequered strip on the snow
      const fz = -RACE_LEN, tiles = [];
      for (const sd of [-1, 1]) add(flagProto, sd * (FREE_HALF - .8), fz, 0, 3.4);
      for (let u = -FREE_HALF + .8; u <= FREE_HALF - .8; u += .45) { const v = wpos(u, fz, 6.2 - Math.sin((u / FREE_HALF + 1) * Math.PI / 2) * .8); fairy.push(v.x, v.y, v.z); const c = FAIRY[Math.abs(Math.round(u * 2)) % FAIRY.length]; fcol.push(c.r * 1.5, c.g * 1.5, c.b * 1.5); }
      for (let i = 0; i < 28; i++) for (let j = 0; j < 2; j++) {
        const u = -FREE_HALF + 1 + i + .5, z = fz + .5 - j;
        tiles.push(P_(new THREE.BoxGeometry(1, .05, 1), (i + j) % 2 ? 0x15161c : 0xf4f6ff, cx(z) + u, gY(u, z) + .05, z, Math.atan2(cy(z - .5) - cy(z + .5), 1), pathYaw(z)));
      }
      const m = new THREE.Mesh(merge(tiles), vcMat); m.userData.own = true; m.receiveShadow = true; this.group.add(m); tiles.forEach(g => g.dispose());
    }
    if (FREE && difficultyOn) {
      // gates on the open line
      if (d >= 1) for (const gz of [z0 - 8]) {   // one gate every 40 m
        if (RACE && Math.abs(gz + RACE_LEN) < 14) continue;
        if (nearHeng(-gz) || nearJump(-gz) || (dlMode() && (dlChute(-gz) > .02 || dlChute(-gz - 12) > .02))) continue;   // a gate you cannot see over the lip would not be fair
        if (tsMode() && (Math.abs(tsTurn(-gz)) > .028 || Math.abs(tsTurn(-gz - 10)) > .034 || tsNearBridge(-gz, 34) || -gz < 60 || tsGroomZone(-gz))) continue;   // in the gentle curves too, never in the sharp part of a hairpin   // on this road: only where it runs straight
        const gu = freeLine(gz), gw = part === 'slalam' ? 4.6 : part === 'moloen' ? 4.8 : part === 'vaer' ? 5.8 : tsMode() ? 7.2 : flMode() ? 6.4 : zmMode() ? 6.6 : niMode() ? 7.4 : gwMode() ? 7.4 : dlMode() ? 6.2 : 5.4;   /* Fløyen and Trollstigen are forgiving */
        const arch = part === 'vaer' && LOF && LOF.portal;
        if (arch) {   // in the fishing village the gate is a rack of stockfish you sled under; its posts are solid
          const g = LOF.portal.clone(); xf(g, cx(gz) + gu, gY(gu, gz) - .05, gz, 0, pathYaw(gz), 0, 1); parts.push(g);
          for (const sd of [-1, 1]) this.colliders.push({ z: gz, u: gu + sd * 3.3, r: .42, hgt: 9, kind: 'hjell' });
          for (let j = 0; j <= 14; j++) { const v = wpos(gu - 3.5 + j * .5, gz + .5, 4.12); fairy.push(v.x, v.y, v.z); const c = FAIRY[j % FAIRY.length]; fcol.push(c.r * 1.3, c.g * 1.3, c.b * 1.3); }
        } else if (lofMode() && LOF2 && LOF2.port) {   // Lofoten: tall banded poles with a buoy and a lantern on top, easy to see in the snowfall
          for (const sd of [-1, 1]) {
            const pu = gu + sd * gw / 2, g = LOF2.port.clone(); xf(g, cx(gz) + pu, gY(pu, gz) - .05, gz, 0, 0, 0, 1.15); parts.push(g);
            const gl = new THREE.Sprite(lampGlowMat); gl.position.set(cx(gz) + pu, gY(pu, gz) + 4.0, gz); gl.scale.setScalar(2.6); this.group.add(gl);
            for (let j = 0; j < 11; j++) { const v = wpos(pu, gz, .35 + j * .3); fairy.push(v.x, v.y, v.z); const c = FAIRY[(sd < 0 ? 0 : 2) % FAIRY.length]; fcol.push(c.r * 1.4, c.g * 1.4, c.b * 1.4); }
          }
        } else if (niMode() || gwMode() || flMode() || tsMode() || zmMode() || dlMode()) flGate(this, gu, gz, gw);
        else for (const sd of [-1, 1]) {
          const pu = gu + sd * gw / 2; add(flagProto, pu, gz, 0, 1.7);
          for (let j = 0; j < 9; j++) { const v = wpos(pu, gz, .35 + j * .3); fairy.push(v.x, v.y, v.z); const c = FAIRY[(sd < 0 ? 0 : 2) % FAIRY.length]; fcol.push(c.r * 1.4, c.g * 1.4, c.b * 1.4); }
        }
        this.gates.push({ z: gz, u: gu, w: gw, done: false });
        busy.push({ z: gz, u: gu });
        if (part === 'slalam' && !nearHeng(-gz) && TREES.kinds.snowman) for (const sd of [-1, 1]) {   // snowmen line the slalom, well outside the poles
          const mu = clamp(gu + sd * 7, -FREE_HALF + 1.2, FREE_HALF - 1.2); if (Math.abs(mu - gu) < 5) continue;
          addTree('snowman', mu, gz, pathYaw(gz) - sd * .4, 2.4, 2.4, -.1); this.colliders.push({ z: gz, u: mu, r: .8, hgt: 2.4, kind: 'snømann' }); busy.push({ z: gz, u: mu });
        }
      }
      // groves of firs, with a snowman, a rock or a log between them; nothing stands near the open line
      const clearOf = (u, z, m) => !nearHeng(-z) && !(RACE && -z > RACE_LEN - 60) && !nearJump(-z, 24, 62) && !(tsMode() && (-z < 60 || -z > RACE_LEN - 80 || tsNearBridge(-z, 45) || tsBendy(-z, 14) || tsGroomZone(-z))) && !(flMode() && (Math.abs(-z - FL_BRIDGE) < 16 || -z > 1196 || (u < 0 && flOpen(-z) > .5 && Math.abs(u) > halfW(z) - 2))) && !(zmMode() && (-z < 60 || -z > 1740)) && !(niMode() && (-z < 60 || -z > 1900)) && !(gwMode() && (-z < 60 || -z > 1900)) && !(dlMode() && (-z < 60 || -z > 1740 || dlChute(-z) > .02)) && Math.abs(u - freeLine(z)) > m && !this.ramps.some(r => Math.abs(r.z - z) < 14 && Math.abs(r.u - u) < 5);
      const spot = (m, tries = 8) => { for (let t = 0; t < tries; t++) { const z = z0 - 2 - R() * (CH - 4), u = (R() - .5) * 2 * (halfW(z) - 1.2); if (clearOf(u, z, m) && busy.every(b => Math.hypot(b.z - z, b.u - u) > 5)) return { z, u }; } return null; };
      if (d >= 1) {
        for (let g = 0, ng = { start: 2, skog: 7, hopp: 1, vidda: 0, slalam: 1, havna: 1, sundet: 0, skjaer: 0, bratta: 2, vaer: 0, moloen: 0, spurt: 0, f_start: 0, f_utsikt: 1, f_gran: 5, f_stein: 2, f_sving: 2, f_eventyr: 4, f_hus: 0, f_marked: 0, ts_plata: 0, ts_ovre: 0, ts_hyller: 0, ts_foss: 0, ts_heng: 0, ts_nedre: 0, ts_skog: 0, ts_dal: 0, z_topp: 0, z_rygg: 1, z_sjo: 1, z_stup: 2, z_lerk: 7, z_alp: 3, z_findeln: 4, z_skog: 7, z_by: 1, z_marked: 0, g_faulhorn: 1, g_bachlager: 1, g_waldspitz: 2, g_svingene: 4, g_nodhalten: 1, g_granskogen: 5, g_plataet: 2, g_bort: 1, g_chapf: 4, g_milchbach: 0, n_hirafu: 0, n_green: 3, n_birk1: 6, n_birk2: 6, n_konayuki: 5, n_pudder: 4, n_boyoso: 3, n_kogen: 5, n_kogen2: 5, n_boyo: 1, d_locatelli: 1, d_skred: 2, d_plato: 3, d_stein: 2, d_opp: 2 }[part]; g < ng; g++) {
          const c = spot(5); if (!c) continue;
          busy.push(c);
          for (let k = 0, n = (part === 'skog' ? 3 : 2) + ((R() * 3) | 0); k < n; k++) {
            const du = c.u + (R() - .5) * 4.5, z = c.z + (R() - .5) * 5, u = clamp(du, -halfW(z) + 1, halfW(z) - 1);   // keep this order of R(): it decides the fixed courses
            if (!clearOf(u, z, 3.8)) continue;
            if (TREES.ok) addTree('small', u, z, R() * 6, .85 + R() * .5, .9 + R() * .6, -.1); else add(PROTO.conifer[(R() * 3) | 0], u, z, R() * 6, .5);
            this.colliders.push({ z, u, r: .8, hgt: 9, kind: 'gran' });
          }
        }
        for (let k = 0, no = { skog: 1, slalam: 0, sundet: 1, skjaer: 0, vaer: 0, moloen: 1, f_start: 0, f_utsikt: 1, f_gran: 1, f_stein: 1, f_sving: 1, f_eventyr: 1, f_hus: 0, f_marked: 0, ts_plata: 1, ts_ovre: 2, ts_hyller: 2, ts_foss: 1, ts_heng: 1, ts_nedre: 2, ts_skog: 2, ts_dal: 1, z_topp: 0, z_rygg: 3, z_sjo: 2, z_stup: 3, z_lerk: 3, z_alp: 2, z_findeln: 2, z_skog: 3, z_by: 0, z_marked: 0, g_faulhorn: 0, g_bachlager: 1, g_waldspitz: 1, g_svingene: 1, g_nodhalten: 1, g_granskogen: 1, g_plataet: 1, g_bort: 1, g_chapf: 1, g_milchbach: 0, n_hirafu: 0, n_green: 2, n_birk1: 2, n_birk2: 2, n_konayuki: 2, n_pudder: 2, n_boyoso: 2, n_kogen: 2, n_kogen2: 2, n_boyo: 0 }[part] ?? 2; k < no; k++) {
          const c = spot(4.5); if (!c) continue;
          busy.push(c); const t = R(), u = c.u, z = c.z;
          if (dlMode() && DOL && t < .85) { const big = t < .45, kk = (R() * 2) | 0, g = DOL[(big ? 'blokk' : 'stein') + kk].clone(); xf(g, cx(z) + u, gY(u, z) - .1, z, 0, R() * 6, 0, big ? 1.2 : 1.1); parts.push(g); this.colliders.push(big ? { z, u, r: 1.7, hgt: 9, kind: 'stein' } : { z, u, r: .95, hgt: 1.0, kind: 'stein' }); }
          else if (niMode() && NISE && t < .45) { const big = t < .2, kk = (R() * 2) | 0, g = NISE[(big ? 'blokk' : 'stein') + kk].clone(); xf(g, cx(z) + u, gY(u, z) - .1, z, 0, R() * 6, 0, 1.15); parts.push(g); this.colliders.push(big ? { z, u, r: 1.5, hgt: 9, kind: 'stein' } : { z, u, r: .95, hgt: 1.0, kind: 'stein' }); }
          else if (gwMode() && GRIND && t < .45) { const big = t < .2, kk = (R() * 2) | 0, g = GRIND[(big ? 'blokk' : 'stein') + kk].clone(); xf(g, cx(z) + u, gY(u, z) - .1, z, 0, R() * 6, 0, 1.15); parts.push(g); this.colliders.push(big ? { z, u, r: 1.5, hgt: 9, kind: 'stein' } : { z, u, r: .95, hgt: 1.0, kind: 'stein' }); }
          else if (zmMode() && ZERM && t < .62) { const big = t < .3, kk = (R() * 2) | 0, g = ZERM[(big ? 'blokk' : 'stein') + kk].clone(); xf(g, cx(z) + u, gY(u, z) - .1, z, 0, R() * 6, 0, 1.15); parts.push(g); this.colliders.push(big ? { z, u, r: 1.5, hgt: 9, kind: 'stein' } : { z, u, r: .95, hgt: 1.0, kind: 'stein' }); }
          else if (t < .3) { add(logProto, u, z, pathYaw(z) + (R() - .5) * .12, 1); this.colliders.push({ z, u, r: .55, w: 2.7, hgt: .9, log: true, kind: 'tømmerstokk' }); }
          else if (t < .7) { if (TREES.kinds.snowman) addTree('snowman', u, z, pathYaw(z) + (R() - .5) * .8, 2.4, 2.4, -.1); else add(PROTO.snowman, u, z, pathYaw(z) + (R() - .5) * .8, .9); this.colliders.push({ z, u, r: .8, hgt: 2.4, kind: 'snømann' }); }
          else { add(PROTO.rock, u, z, R() * 6, .9 + R() * .3, -.22); this.colliders.push({ z, u, r: 1.0, hgt: 1.0, kind: 'stein' }); }
        }
      }
      // a trail of gifts hidden off the open line, now and then
      if (d >= 2 && R() < (part === 'vidda' ? 1 : .4)) {
        const side = R() < .5 ? -1 : 1, zs = z0 - 4 - R() * 10;
        for (let k = 0, last = null; k < 7; k++) {
          const z = zs - k * 2.6, want = clamp(freeLine(z) + side * (6 + Math.sin(k * .8)), -halfW(z) + 1, halfW(z) - 1);
          const u = last = last === null ? want : last + clamp(want - last, -1, 1);   // never swings faster sideways than the sled can follow
          if (!niMode() && !gwMode() && !hoppMode() && !flMode() && !tsMode() && !zmMode() && !dlMode() && !this.colliders.some(o => Math.abs(o.z - z) < o.r + 1.5 && Math.abs(o.u - u) < (o.w || o.r) + 1)) spawnCoin(u, z, 0);
        }
      }
      if (flMode()) for (const [from, n, side] of FL_TRAILS) for (let k = 0, last = null; k < n; k++) {
        const z = -(from + k * 2.6), want = freeLine(z) + side * 2.6 * Math.sin(Math.PI * (k + .5) / n);
        const u = last = last === null ? want : last + clamp(want - last, -.8, .8);
        if (z <= z0 && z > z0 - CH && !this.colliders.some(o => Math.abs(o.z - z) < o.r + 1.5 && Math.abs(o.u - u) < (o.w || o.r) + 1)) spawnCoin(u, z, 0);
      }
      if (dlMode()) for (const [from, n, side] of DL_TRAILS) for (let k = 0, last = null; k < n; k++) {
        const z = -(from + k * 2.6), want = freeLine(z) + side * 2.6 * Math.sin(Math.PI * (k + .5) / n);
        const u = last = last === null ? want : last + clamp(want - last, -.8, .8);
        if (z <= z0 && z > z0 - CH && !this.colliders.some(o => Math.abs(o.z - z) < o.r + 1.5 && Math.abs(o.u - u) < (o.w || o.r) + 1)) spawnCoin(u, z, 0);
      }
      if (zmMode()) for (const [from, n, side] of ZM_TRAILS) for (let k = 0, last = null; k < n; k++) {
        const z = -(from + k * 2.6), want = freeLine(z) + side * 2.6 * Math.sin(Math.PI * (k + .5) / n);
        const u = last = last === null ? want : last + clamp(want - last, -.8, .8);
        if (z <= z0 && z > z0 - CH && !this.colliders.some(o => Math.abs(o.z - z) < o.r + 1.5 && Math.abs(o.u - u) < (o.w || o.r) + 1)) spawnCoin(u, z, 0);
      }
      if (niMode()) for (const [from, n, side] of NI_TRAILS) for (let k = 0, last = null; k < n; k++) {
        const z = -(from + k * 2.6), want = freeLine(z) + side * 2.6 * Math.sin(Math.PI * (k + .5) / n);
        const u = last = last === null ? want : last + clamp(want - last, -.8, .8);
        if (z <= z0 && z > z0 - CH && !this.colliders.some(o => Math.abs(o.z - z) < o.r + 1.5 && Math.abs(o.u - u) < (o.w || o.r) + 1)) spawnCoin(u, z, 0);
      }
      if (gwMode()) for (const [from, n, side] of GW_TRAILS) for (let k = 0, last = null; k < n; k++) {
        const z = -(from + k * 2.6), want = freeLine(z) + side * 2.6 * Math.sin(Math.PI * (k + .5) / n);
        const u = last = last === null ? want : last + clamp(want - last, -.8, .8);
        if (z <= z0 && z > z0 - CH && !this.colliders.some(o => Math.abs(o.z - z) < o.r + 1.5 && Math.abs(o.u - u) < (o.w || o.r) + 1)) spawnCoin(u, z, 0);
      }
      if (tsMode()) for (const [from, n, side] of TS_TRAILS) for (let k = 0, last = null; k < n; k++) {
        const z = -(from + k * 2.6), want = clamp(freeLine(z) + side * 2.4 * Math.sin(Math.PI * (k + .5) / n), -halfW(z) + 1.2, halfW(z) - 1.2);
        const u = last = last === null ? want : last + clamp(want - last, -.8, .8);
        if (z <= z0 && z > z0 - CH && !this.colliders.some(o => Math.abs(o.z - z) < o.r + 1.5 && Math.abs(o.u - u) < (o.w || o.r) + 1)) spawnCoin(u, z, 0);
      }
      if (hoppMode()) for (const [from, n, side] of HOPP_TRAILS) for (let k = 0, last = null; k < n; k++) {
        const z = -(from + k * 2.6), want = freeLine(z) + side * 3 * Math.sin(Math.PI * (k + .5) / n);
        const u = last = last === null ? want : last + clamp(want - last, -.8, .8);   // gentle enough to follow at full speed
        if (z <= z0 && z > z0 - CH && !this.colliders.some(o => Math.abs(o.z - z) < o.r + 1.5 && Math.abs(o.u - u) < (o.w || o.r) + 1)) spawnCoin(u, z, 0);
      }
    }
    if (difficultyOn && d >= 2) {
      // standing thieves (bowling pins)
      if (!FREE && R() < .42 + diff * .3) {
        const cnt = R() < .3 + diff * .3 ? 2 : 1;
        for (let k = 0; k < cnt; k++) {
          const z = z0 - 5 - R() * (CH - 8), u = CTRL.lanes ? laneU(((R() * 3) | 0) - 1, z) : (R() - .5) * 11 * zoneK(z);
          if (free(z, u, 5, 2.5) && (!CTRL.lanes || busy.every(b => !b.row || Math.abs(b.z - z) > 8))) { spawnPin(u, z); busy.push({ z, u }); }
        }
      }
      // pickups
      const pk = R();
      const z = z0 - 5 - R() * (CH - 8), u = reachableU(z, CTRL.lanes ? laneU(((R() * 3) | 0) - 1, z) : (R() - .5) * 11 * zoneK(z));
      if (!FREE && u !== null && free(z, u, 4, 2) && (!CTRL.lanes || busy.every(b => !b.row || Math.abs(b.z - z) > 6))) {
        if (pk < .45) spawnPickup('ammo', u, z);
        else if (pk < .53) spawnPickup('heart', u, z);
        else if (pk < .8) spawnPickup('gift', u, z);
      }
      // power-up: rocket sled or magnet, one on screen at a time
      if (CTRL.lanes && index > 5 && R() < .16) {
        const z = z0 - 6 - R() * (CH - 10), u = reachableU(z, laneU(((R() * 3) | 0) - 1, z)), kind = R() < .5 ? 'rocket' : 'magnet';
        if (u !== null && free(z, u, 5, 2.5) && busy.every(b => !b.row || Math.abs(b.z - z) > 8) && !pickups.some(p => p.type === 'rocket' || p.type === 'magnet')) { spawnPickup(kind, u, z); busy.push({ z, u }); }
      }
      // gift trail to follow (arcs over low obstacles and ramps)
      if (!CTRL.lanes && !FREE && R() < .9) {
        let u = (R() - .5) * 10; const zs = z0 - 3 - R() * 8, n = 6 + ((R() * 6) | 0), drift = (R() - .5) * .9;
        for (let k = 0; k < n; k++) {
          const z = zs - k * 2.7; if (z < z0 - CH + 1) break;
          u = clamp(u + drift + Math.sin(k * .9) * .3, -6 * zoneK(z), 6 * zoneK(z));
          let h = 0, skip = false;
          for (const o of this.colliders) if (Math.abs(o.z - z) < o.r + 1.7 && Math.abs(o.u - u) < (o.w || o.r) + .9) { if (o.hgt <= 1.1) h = 1.5; else skip = true; }
          for (const r of this.ramps) if (Math.abs(r.z - z) < r.L / 2 + 1 && Math.abs(r.u - u) < r.w / 2 + .5) h = 1.5;
          if (!skip) spawnCoin(u, z, h);
        }
      }
      // ice patch (thieves slip, you slide)
      if (FEATURES.ice && R() < .34) {
        const z = z0 - 6 - R() * (CH - 12), u = CTRL.lanes ? laneU(((R() * 3) | 0) - 1, z) : (R() - .5) * 8 * zoneK(z);
        if (free(z, u, 6, 3) && (!CTRL.lanes || busy.every(b => !b.row || Math.abs(b.z - z) > 9))) {
          const m = new THREE.Mesh(iceGeo, iceMat); wpos(u, z, .05, m.position);
          m.rotation.set(-Math.atan(cy(z + .5) - cy(z - .5)), pathYaw(z), 0, 'YXZ'); const irx = CTRL.lanes ? laneW(z) * .55 : 2.3; m.scale.set(irx, 1, 3.4); m.receiveShadow = true;
          this.group.add(m); this.ices.push({ z, u, rx: irx, rz: 3.4, hit: new Set(), pl: false }); busy.push({ z, u });
        }
      }
      // snow-heavy branch over the path: shoot it when a thief is underneath
      if (FEATURES.snowTraps && R() < .4) {
        const side = R() < .5 ? -1 : 1, z = z0 - 8 - R() * (CH - 16);
        const tu = side * (halfW(z) + 2.8);
        if (TREES.ok) addTree('big', tu, z, R() * 6, 1.15, 1.2); else add(PROTO.conifer[(R() * 3) | 0], tu, z, R() * 6, 1.35, -.2);
        spawnTrap(side, z);
      }
    }
    if (CTRL.lanes) for (let i = coins.length - 1; i >= 0; i--) {   // no gift inside something you cannot ride through (you duck under the banners)
      const c = coins[i];
      if (this.colliders.some(o => (o.hgt || 9) > 1.2 && o.kind !== 'julebanner' && c.h < (o.hgt || 9) - .6 && Math.abs(o.z - c.z) < o.r + .3 && Math.abs(o.u - c.u) < (o.w || o.r) + .45)) coins.splice(i, 1);
    }
    for (const gp of glows) { const sp = new THREE.Sprite(plowGlowMat); sp.position.copy(gp); sp.scale.setScalar(1.6); sp.userData.beacon = true; this.group.add(sp); }
    if (parts.length) {
      const m = new THREE.Mesh(merge(parts), chunkMat); m.userData.own = true; m.castShadow = m.receiveShadow = true; this.group.add(m);
      parts.forEach(p => p.dispose());
    }
    if (hparts.length) {
      const m = new THREE.Mesh(merge(hparts), houseMat); m.userData.own = true; m.castShadow = m.receiveShadow = true; this.group.add(m);
      hparts.forEach(p => p.dispose());
      if (GFX) { const w2 = GFX.sideWindows(houses, index); if (w2) { const wm = new THREE.Mesh(w2, fxWinMat); wm.userData.own = true; this.group.add(wm); } }
    }
    if (fairy.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(fairy, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(fcol, 3));
      const p = new THREE.Points(g, fairyMat); p.userData.own = true; this.group.add(p);
    }
    if (logs.length) {
      const m = new THREE.Mesh(merge(logs), vcMat); m.userData.own = true; m.castShadow = m.receiveShadow = true; this.group.add(m);
      logs.forEach(p => p.dispose());
    }
    if (aparts.length) {
      const m = new THREE.Mesh(merge(aparts), ARCH.mat); m.userData.own = true; m.castShadow = m.receiveShadow = true; this.group.add(m);
      aparts.forEach(p => p.dispose());
    }
    if (GFX) GFX.world.chunk(this, chunks.indexOf(this), { rows, houses });
  }
}
/* the woods round the choosing hill: young firs and bushes along the edge, tall firs behind them, all moving past with the hill */
const PICK_WOODS = [   // [from, to (metres to the side), trees per 10 m and side, kinds, smallest, largest]
  [7.8, 10.2, 1.5, ['small', 'bush', 'small'], .55, 1],
  [10, 15.5, 3, ['mid', 'small', 'mid'], .75, 1.2],
  [15, 25, 3.4, ['big', 'mid', 'big'], .85, 1.35],
  [24, 44, 2.6, ['big', 'big', 'mid'], 1, 1.55],
];
function pickWoods(chunk, z0, R) {
  for (const side of [-1, 1]) for (const [from, to, per, kinds, lo, hi] of PICK_WOODS) {
    const n = Math.round(per * CH / 10);
    for (let i = 0; i < n; i++) {
      const E = pickEdge(), z = z0 - (i + .15 + .7 * R()) / n * CH, u = side * ((side > 0 ? E.left : E.right) + .7 + (from - 7.8) + R() * (to - from)), sc = (lo + R() * (hi - lo)) * (E.right < 5 && from < 12 ? .75 : 1);
      let k = kinds[Math.floor(R() * kinds.length)]; if (Math.abs(u) > halfW(z) + TREE_FAR && TREES.kinds[k + 'Far']) k += 'Far';
      const r = .4 * sc, y = GFX && GFX.on ? Math.min(drawnY(u, z), drawnY(u - r, z), drawnY(u + r, z)) : gY(u, z);
      _M.compose(_V.set(cx(z) + u, y - .2, z), _Q.setFromEuler(_E.set(0, R() * 6.28, 0)), _S.set(sc, sc * (.9 + R() * .25), sc));
      chunk.trees.push({ k, m: _M.clone() });
    }
  }
  treesDirty = true;
}
/* lantern posts with strings of warm bulbs hung between them, a line on each side; the same few posts are moved up as the hill passes */
const pickEdge = () => camera.aspect < .8 ? { left: 2.7, right: 3.35 } : { left: 5.9, right: 7.1 };   // an upright phone shows a much narrower strip
const PICK_LAMPS = { every: 9, n: 12, high: 2.35, bulbs: 9, sag: .42 };
let pickLamps = null;
function makePickLamps() {
  const L = PICK_LAMPS, root = new THREE.Group(), wood = new THREE.MeshStandardMaterial({ color: 0x2a1d16, roughness: .9 }), pole = new THREE.CylinderGeometry(.05, .075, L.high, 7).translate(0, L.high / 2, 0);
  const cap = new THREE.BoxGeometry(.26, .06, .26), glass = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(3.4, 2.2, .9) }), lamp = new THREE.BoxGeometry(.15, .2, .15);
  const glow = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(1.7, 1.05, .42), transparent: true, opacity: .8, blending: THREE.AdditiveBlending, depthWrite: false });
  const posts = [];
  for (const side of [-1, 1]) for (let i = 0; i < L.n; i++) {
    const g = new THREE.Group(), a = new THREE.Mesh(pole, wood), b = new THREE.Mesh(lamp, glass), c = new THREE.Mesh(cap, wood), s = new THREE.Sprite(glow);
    a.castShadow = true; b.position.y = L.high + .1; c.position.y = L.high + .23; s.position.y = L.high + .1; s.scale.setScalar(1.15); g.add(a, b, c, s); root.add(g); posts.push({ g, side, i });
  }
  const count = 2 * L.n * L.bulbs, geo = new THREE.BufferGeometry(), colours = new Float32Array(count * 3);
  const tones = [[3.4, 2.3, .9], [3.4, .6, .4], [.6, 2.6, 1], [3.4, 2.3, .9], [.7, 1.4, 3.4]];
  for (let i = 0; i < count; i++) colours.set(tones[i % tones.length], i * 3);
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3)); geo.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  const bulbs = new THREE.Points(geo, new THREE.PointsMaterial({ size: .62, map: glowTex, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
  bulbs.frustumCulled = false; root.add(bulbs); root.visible = false; scene.add(root);
  return { root, posts, bulbs, at: null };
}
const _pa = new THREE.Vector3(), _pb = new THREE.Vector3();
function updatePickLamps() {
  if (!PICK) { if (pickLamps) pickLamps.root.visible = false; return; }
  const L = PICK_LAMPS; pickLamps = pickLamps || makePickLamps(); pickLamps.root.visible = true;
  const first = Math.floor(-P.z / L.every) - 7;   // most of them uphill, where the camera looks
  if (pickLamps.at === first) return; pickLamps.at = first;
  let n = 0; const at = bulbs_ => bulbs_.geometry.attributes.position, E = pickEdge(), place = (side, k, out) => { const z = -(k * L.every); return wpos(side > 0 ? E.left : -E.right, z, 0, out); };
  for (const p of pickLamps.posts) place(p.side, first + p.i, p.g.position);
  for (const side of [-1, 1]) for (let i = 0; i < L.n; i++) {
    place(side, first + i, _pa); place(side, first + i + 1, _pb);
    for (let j = 0; j < L.bulbs; j++) { const t = (j + .5) / L.bulbs; at(pickLamps.bulbs).setXYZ(n++, lerp(_pa.x, _pb.x, t), lerp(_pa.y, _pb.y, t) + L.high - .02 - Math.sin(Math.PI * t) * L.sag, lerp(_pa.z, _pb.z, t)); }
  }
  at(pickLamps.bulbs).needsUpdate = true;
}
function rampGeo(u, z, W, L, H) {
  const zs = z + L / 2, ze = z - L / 2, w = W / 2;
  const A = wpos(u - w, zs, 0), B = wpos(u + w, zs, 0), Cc = wpos(u - w, ze, H), D = wpos(u + w, ze, H), E = wpos(u - w, ze, 0), F = wpos(u + w, ze, 0);
  const tri = [A, B, D, A, D, Cc, Cc, D, F, Cc, F, E, A, Cc, E, B, F, D];
  const g = new THREE.BufferGeometry();
  const p = []; tri.forEach(v => p.push(v.x, v.y - .05, v.z));
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.computeVertexNormals();
  const c = new THREE.Color(0xf4f7ff), cols = []; for (let k = 0; k < tri.length; k++) cols.push(c.r, c.g, c.b);
  g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  return g;
}
/* ---- GLB tree pack (models/trees.js): instanced, alpha-cut, lit like the rest of the scene ---- */
const TREES = { ok: false, kinds: {} };
let treesDirty = false;
const TREE_CAP = 700;
// our own firs (tools/blender/firs.py). Phones get the lighter set.
const TREE_DEFS = (lo => ({ big: ['FirBig' + lo, 6.8], mid: ['FirMid' + lo, 5.6], small: ['FirSmall' + lo, 2.9], bush: ['Shrub' + lo, 1.9],
  bigFar: ['FirBigLo', 6.8], midFar: ['FirMidLo', 5.6], bushFar: ['ShrubLo', 1.9] }))(matchMedia('(pointer: coarse)').matches ? 'Lo' : '');
const TREE_FAR = 9;   // metres outside the run: from there the light version looks the same and casts no shadow
const treeMats = new Map();
function treeMat(m) {
  if (treeMats.has(m.uuid)) return treeMats.get(m.uuid);
  const n = new THREE.MeshStandardMaterial({ map: m.map || null, color: m.color.clone(), vertexColors: !!m.vertexColors, roughness: .92, metalness: 0 });
  const own = /^Own/.test(m.name);                       // our firs carry their own modelled snow, so no painted-on whitening
  if (own) { n.defines = { OWN_SNOW: 1 }; n.side = THREE.DoubleSide; }
  if (n.map) { n.map.colorSpace = THREE.SRGBColorSpace; n.map.anisotropy = renderer.capabilities.getMaxAnisotropy(); n.alphaTest = .42; n.side = THREE.DoubleSide; n.alphaToCoverage = !isTouch && !IS_IOS; }
  n.color.multiply(n.map && (own || /Branch/i.test(m.name)) ? new THREE.Color().setRGB(1.5, 1.62, 1.8) : new THREE.Color().setRGB(1.15, 1.2, 1.3));   // lift the dark needles into the cold moonlight
  n.onBeforeCompile = sh => {                                                  // same cool rim as the hand-built world + snow dusting on top faces
    sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>',
      `{ float rim=pow(clamp(1.-abs(dot(normal,normalize(vViewPosition))),0.,1.),3.); outgoingLight+=vec3(.3,.42,.85)*rim*.28; }
       #include <opaque_fragment>`);
  };
  if (GFX) GFX.patchTree(n);
  treeMats.set(m.uuid, n); return n;
}
async function loadTrees() {
  if (!window.TREES_GLB) return;
  try {
    const raw = atob(window.TREES_GLB), buf = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
    const gltf = await new GLTFLoader().parseAsync(buf.buffer, '');
    gltf.scene.updateMatrixWorld(true);
    let gltf2 = null;                                  // V2 spruces (tools/blender/firs_v2.py); the shrub stays V1
    if (window.TREES_GLB_V2) { try { const r2 = atob(window.TREES_GLB_V2), b2 = new Uint8Array(r2.length); for (let i = 0; i < r2.length; i++) b2[i] = r2.charCodeAt(i); gltf2 = await new GLTFLoader().parseAsync(b2.buffer, ''); gltf2.scene.updateMatrixWorld(true); } catch (e) { console.warn('[trees] V2 failed, using V1', e); } }
    for (const [k, [name, H]] of Object.entries(TREE_DEFS)) {
      const node = (gltf2 && gltf2.scene.getObjectByName(name)) || gltf.scene.getObjectByName(name) || gltf.scene.getObjectByName(name.replace(/\./g, '')); if (!node) continue;
      const parts = []; node.traverse(o => { if (o.isMesh) parts.push({ g: o.geometry.clone().applyMatrix4(o.matrixWorld), m: o.material, trunk: /Trunk/i.test(o.name) }); });
      if (!parts.length) continue;
      const box = new THREE.Box3(); parts.forEach(p => { p.g.computeBoundingBox(); box.union(p.g.boundingBox); });
      const tr = parts.find(p => p.trunk), cbox = tr ? tr.g.boundingBox : box, c = cbox.getCenter(new THREE.Vector3()), sc = H / (box.max.y - box.min.y);
      for (const p of parts) {
        p.g.translate(-c.x, -box.min.y, -c.z); p.g.scale(sc, sc, sc); p.g.computeBoundingSphere();
        const im = new THREE.InstancedMesh(p.g, treeMat(p.m), TREE_CAP); im.count = 0; im.frustumCulled = false; im.castShadow = im.receiveShadow = true; if (/Far$/.test(k) || p.m.name === 'OwnSnow') im.castShadow = false;   // the needles under the snow already throw the shadow
        scene.add(im); p.im = im;
      }
      TREES.kinds[k] = parts;
    }
    TREES.ok = ['big', 'mid', 'small'].every(k => TREES.kinds[k]);
  } catch (e) { console.warn('[trees] GLB failed, using procedural trees', e); TREES.ok = false; }
}
function rebuildTrees() {
  treesDirty = false; if (!Object.keys(TREES.kinds).length) return;
  const cnt = {}; for (const k in TREES.kinds) cnt[k] = 0;
  for (const c of chunks) for (const t of c.trees) { const parts = TREES.kinds[t.k]; if (!parts) continue; const i = cnt[t.k]++; if (i >= TREE_CAP) continue; for (const p of parts) p.im.setMatrixAt(i, t.m); }
  for (const k in TREES.kinds) for (const p of TREES.kinds[k]) { p.im.count = Math.min(TREE_CAP, cnt[k]); p.im.instanceMatrix.needsUpdate = true; }
}
const chunks = Array.from({ length: NCH }, () => new Chunk());
let chunkBase = -99999;
function ensureChunks(force) {
  const first = Math.floor(-P.z / CH) - (PICK ? 5 : 1);
  if (!force && first === chunkBase) return;
  chunkBase = first;
  const need = []; for (let i = first; i < first + NCH; i++) need.push(i);
  const have = new Set(chunks.map(c => c.index));
  const freeC = chunks.filter(c => !need.includes(c.index));
  for (const i of need) if (!have.has(i)) freeC.pop().build(i);
  if (treesDirty) rebuildTrees();
}
function nearbyChunks(z) { const i = Math.floor(-z / CH); return [chunkMap.get(i - 1), chunkMap.get(i), chunkMap.get(i + 1)].filter(Boolean); }
// lane mode: is lane l free of solid things between z0 (near) and z1 (further ahead, more negative)? low=true ignores logs/banners
function laneClear(l, z0, z1, low = false) {
  const hit = (u, z, w, len = 0) => z < z0 + len && z > z1 - len && Math.abs(u - laneU(l, z)) < w + laneW(z) * .4;
  for (const g of groomers) if (hit(g.u, g.z, 1.2, 3.5)) return false;
  for (const c of crossers) if (hit(c.u, c.z, 1.2)) return false;
  for (const c of nearbyChunks((z0 + z1) / 2)) {
    for (const o of c.colliders) if (!(low && (o.log || o.duck)) && hit(o.u, o.z, o.w || o.r)) return false;
    for (const o of c.ramps) if (hit(o.u, o.z, o.w / 2, 3)) return false;
  }
  return true;
}
// is there an obstacle row within d metres ahead of the player? (keeps speech bubbles away from the action)
function rowAhead(d) {
  for (const g of groomers) { const dz = P.z - g.z; if (dz > -3 && dz < d) return true; }
  for (const c of nearbyChunks(P.z - d / 2)) for (const o of c.colliders) { const dz = P.z - o.z; if (dz > 0 && dz < d) return true; }
  return false;
}
function obstacleAhead(z, lat, from, to, width) {
  for (const c of crossers) { const dz = z - c.z; if (dz > from - 2 && dz < to + 2 && Math.abs(c.u - lat) < width + 1.2) return { u: c.u, r: 1.2 }; }
  for (const g of groomers) { const dz = z - g.z; if (dz > from - 3 && dz < to + 3 && Math.abs(g.u - lat) < width + 1.2) return { u: g.u, r: 1.3 }; }
  for (const c of nearbyChunks(z - (from + to) / 2)) {
    for (const o of c.colliders) { const dz = z - o.z; if (dz > from && dz < to && Math.abs(o.u - lat) < width + (o.w || o.r)) return o.w ? { u: o.u, r: o.w } : o; }
    for (const o of c.ramps) { const dz = z - o.z; if (dz > from && dz < to + 3 && Math.abs(o.u - lat) < width + o.w / 2) return { u: o.u, r: o.w / 2 }; }
  }
  return null;
}

/* ================================================================
   Slapstick props: snow-branch traps, KO stars, flying hats, speech bubbles
================================================================ */
const trapProto = merge([
  P_(new THREE.CylinderGeometry(.07, .2, 6.6, 6), C.bark, -3.3, 4.55, 0, 0, 0, Math.PI / 2 + .06),
  P_(new THREE.CylinderGeometry(.03, .07, 1.6, 5), C.bark, -2.4, 4.9, .3, .5, 0, .9),
  P_(new THREE.CylinderGeometry(.03, .07, 1.4, 5), C.bark, -4.3, 4.75, -.3, -.4, 0, 1.2),
  P_(new THREE.BoxGeometry(5.4, .14, .3), C.snow, -3.5, 4.7, 0, 0, 0, .06),
]);
const lumpProto = merge([P_(new THREE.SphereGeometry(.95, 14, 10), C.snow, 0, 0, 0, 0, 0, 0, 1.3, .8, 1.1),
  P_(new THREE.SphereGeometry(.7, 12, 9), C.snowB, .6, .25, .2), P_(new THREE.SphereGeometry(.65, 12, 9), C.snow, -.55, .2, -.2)]);
const glintMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(2.2, 1.9, 1.2), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
const traps = [];
const trapPool = Array.from({ length: 5 }, () => {
  const g = new THREE.Group(), br = new THREE.Mesh(trapProto, vcMat), lump = new THREE.Mesh(lumpProto, vcMat), gl = new THREE.Sprite(glintMat);
  lump.position.set(-5.4, 5.25, 0); gl.scale.setScalar(1.4); gl.position.set(0, .3, 0); lump.add(gl);
  br.castShadow = lump.castShadow = true; g.add(br, lump); g.visible = false; scene.add(g);
  return { g, br, lump, gl, used: false };
});
function spawnTrap(side, z) {
  const it = trapPool.find(t => !t.used); if (!it) return;
  it.used = true; it.g.visible = true; it.lump.visible = true; it.gl.visible = true; it.lump.position.set(-5.4, 5.25, 0); it.lump.scale.set(1, 1, 1);
  const tu = side * (halfW(z) + 2.8);
  placeOnPath(it.g, tu, z, -.2); it.g.rotation.x = 0; it.g.scale.set(side > 0 ? 1 : -1, 1, 1);
  traps.push({ it, side, z, lu: tu - side * 5.4, state: 'armed', t: 0, fy: 5.25, vy: 0 });
}
const starTex = canvasTex(64, 64, (g, w) => {
  g.translate(w / 2, w / 2); g.fillStyle = '#fff'; g.beginPath();
  for (let i = 0; i < 10; i++) { const r = i % 2 ? 11 : 28, a = i * Math.PI / 5 - Math.PI / 2; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
  g.fill();
});
const starMat = new THREE.SpriteMaterial({ map: starTex, color: new THREE.Color().setRGB(2.6, 2.1, .7), depthWrite: false, transparent: true });
function makeStars() {
  const g = new THREE.Group();
  for (let i = 0; i < 5; i++) { const s = new THREE.Sprite(starMat); const a = i / 5 * Math.PI * 2; s.position.set(Math.cos(a) * .6, Math.sin(i * 2.1) * .12, Math.sin(a) * .6); s.scale.setScalar(.34); g.add(s); }
  g.visible = false; scene.add(g); return g;
}
const bubbles = [];
function say(getPos, text, dur = 1.9, owner = null, force = false) {
  if (isTouch && state === 'play') return;                 // no speech bubbles over the view on a phone
  if (!force && state === 'play' && rowAhead(40)) return;  // never talk while an obstacle row is close
  if (owner && owner.bubble) { owner.bubble.t = 99; }
  const el = document.createElement('div'); el.className = 'bubble'; el.textContent = text; $('pops').appendChild(el);
  const b = { el, getPos, t: 0, dur, owner }; if (owner) owner.bubble = b; bubbles.push(b);
}
const _bv = new THREE.Vector3();
function updateBubbles(dt) {
  const W = innerWidth, H = innerHeight;
  for (let i = bubbles.length - 1; i >= 0; i--) {
    const b = bubbles[i]; b.t += dt;
    b.getPos(_bv); _bv.project(camera);
    const k = b.t < .15 ? .6 + b.t / .15 * .4 : 1, a = b.t > b.dur - .3 ? Math.max(0, (b.dur - b.t) / .3) : 1;
    b.el.style.transform = `translate(${(_bv.x * .5 + .5) * W}px,${(-_bv.y * .5 + .5) * H}px) translate(-50%,-100%) scale(${k})`;
    b.el.style.opacity = _bv.z > 1 ? 0 : a;
    if (b.t > b.dur) { b.el.remove(); bubbles.splice(i, 1); if (b.owner && b.owner.bubble === b) b.owner.bubble = null; }
  }
}
const LINES = {
  taunt: ['Ta oss om du kan!', 'Hehe! Gavene er våre!', 'Den ungen der igjen?!', 'Kjør fortere, Kåre!', 'Jeg HATER snø!', 'Se opp! En hel sekk med snøballer!', 'Ikke se bak deg, Bjarne!'],
  hurt: ['AU!', 'Nesa mi!', 'Kald! Kald! KALD!', 'Det var lua mi!', 'Han siktet på meg!', 'Øyet mitt!'],
  ko: ['Mammaaa!', 'Ikke igjen...', 'Jeg ser stjerner...', 'Hvem skrudde av lyset?'],
  guard: ['Stopp der!', 'Ingen aking etter mørkets frembrudd!', 'Hei, du med lua!', 'Jeg skal ta deg!', 'Den kjelka er beslaglagt!'],
  pin: ['Stopp der, gutt!', 'Gi deg!', 'Hvor skal DU?', 'Nei nei nei nei—'],
  slip: ['Uoooa—!', 'IS?! Hvem la IS her?!', 'Jeg glir! Jeg glir!'],
  snow: ['AAAH!', 'Hvem kastet det TREET?!'],
};
const line = k => LINES[k][(Math.random() * LINES[k].length) | 0];

/* ================================================================
   Sled-runner trails (grooves in the snow)
================================================================ */
const _tv = new THREE.Vector3(), GROOVE = new THREE.Color(0x3a4c8c);
class Trail {
  constructor(offs, w = .06, N = 110, gap = .45, alpha = .42) {
    this.offs = offs; this.w = w; this.N = N; this.gap = gap; this.alpha = alpha; this.pts = []; this.last = null;
    const nv = N * offs.length * 2;
    this.pos = new Float32Array(nv * 3); this.col = new Float32Array(nv * 4);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    const idx = [];
    for (let r = 0; r < offs.length; r++) for (let i = 0; i < N - 1; i++) { const a = (r * N + i) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    g.setIndex(idx); this.geo = g;
    this.mesh = new THREE.Mesh(g, trailMat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 1; scene.add(this.mesh);
  }
  reset() { this.pts.length = 0; this.last = null; this.write(); }
  push(u, z, on, yaw) {
    if (!trailMat.visible) { if (this.pts.length) { this.pts.length = 0; this.last = null; } return; }   // SnowFX presses real grooves into the snow instead
    if (this.last !== null && Math.abs(this.last - z) < this.gap) { if (this.pts.length) { this.pts[0].u = u; this.pts[0].z = z; this.write(); } return; }
    this.last = z; this.pts.unshift({ u, z, on, yaw }); if (this.pts.length > this.N) this.pts.pop(); this.write();
  }
  write() {
    const n = this.pts.length, N = this.N;
    for (let r = 0; r < this.offs.length; r++) for (let i = 0; i < N; i++) {
      const p = this.pts[Math.min(i, n - 1)], k = (r * N + i) * 2;
      for (let e = 0; e < 2; e++) {
        const v = k + e;
        if (p) {
          const c = Math.cos(p.yaw || 0), off = this.offs[r] * c;
          wpos(p.u + off + (e ? this.w : -this.w), p.z + this.offs[r] * Math.sin(p.yaw || 0) * .0, .035, _tv);
          this.pos[v * 3] = _tv.x; this.pos[v * 3 + 1] = _tv.y; this.pos[v * 3 + 2] = _tv.z;
        }
        const a = p && i < n && p.on ? this.alpha * Math.pow(1 - i / N, .6) : 0;
        this.col[v * 4] = GROOVE.r; this.col[v * 4 + 1] = GROOVE.g; this.col[v * 4 + 2] = GROOVE.b; this.col[v * 4 + 3] = a;
      }
    }
    this.geo.attributes.position.needsUpdate = this.geo.attributes.color.needsUpdate = true;
  }
}
const playerTrail = new Trail([-.31, .31], .055);
const setShadow = (o, cast = true, rec = true) => o.traverse(m => { if (m.isMesh) { m.castShadow = cast; m.receiveShadow = rec; } });

/* ================================================================
   Characters
================================================================ */
const knitMat = new THREE.MeshStandardMaterial({ map: knitTex, roughness: 1 });
function makeSled(o = {}) {
  const len = o.len || 1.5, wid = o.wid || .64, L = [];
  for (const side of [-1, 1]) {
    const x = side * wid / 2;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x, .05, len / 2), new THREE.Vector3(x, 0, 0), new THREE.Vector3(x, .01, -len / 2 + .1),
      new THREE.Vector3(x, .1, -len / 2 - .12), new THREE.Vector3(x, .3, -len / 2 - .1), new THREE.Vector3(x, .36, -len / 2 + .06)]);
    L.push(paint(new THREE.TubeGeometry(curve, 24, .032, 6), o.runner || 0xa3281f));
    for (const zz of [len / 2 - .18, 0, -len / 2 + .3]) L.push(P_(new THREE.BoxGeometry(.05, .3, .05), o.wood || C.woodL, x, .17, zz));
  }
  const n = o.slats || 5;
  for (let i = 0; i < n; i++) L.push(P_(new THREE.BoxGeometry((wid - .02) / n - .025, .04, len * .82), o.wood || C.woodL, -wid / 2 + .01 + (i + .5) * (wid - .02) / n, .34, .02));
  for (const zz of [len / 2 - .18, -len / 2 + .3]) L.push(P_(new THREE.BoxGeometry(wid + .1, .05, .08), o.dark || 0x7a4f2a, 0, .3, zz));
  return new THREE.Mesh(merge(L), vcMat);
}
/* The thieves, the park keeper and the nisse are sculpted in Blender (models/people.js, tools/blender/people.py).
   Same moving parts as the code-built figure below, which stays as the fallback and still builds the kid's rig. */
const PEOPLE_CACHE = {};
const person_ = name => {
  if (!(name in PEOPLE_CACHE)) {
    const h = window.PEOPLE_PACK && window.PEOPLE_PACK[name];
    try { PEOPLE_CACHE[name] = h ? packedGeo(h) : null; } catch (e) { console.warn('[people] using the old figure', name, e); PEOPLE_CACHE[name] = null; }
  }
  return PEOPLE_CACHE[name];
};
function packedPerson(o) {
  const sit = o.pose === 'sit', m = o.model;
  const geo = [m + (sit ? '_sit' : '_stand'), m + '_arm_l', m + '_arm_r', ...(sit ? [] : [m + '_leg'])].map(person_);
  if (geo.some(g => !g)) return null;
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  body.add(new THREE.Mesh(geo[0], vcMat));
  const arms = [-1, 1].map((s, i) => {
    const a = new THREE.Group(); a.position.set(s * (sit ? .27 : .29), sit ? .66 : .54, 0);
    a.add(new THREE.Mesh(geo[1 + i], vcMat));
    a.rotation.x = sit ? 1.05 : 0; a.rotation.z = s * .12; body.add(a); return a;
  });
  const legs = sit ? [] : [-1, 1].map(s => { const l = new THREE.Group(); l.position.set(s * .15, 0, 0); l.add(new THREE.Mesh(geo[3], vcMat)); root.add(l); return l; });
  const sack = o.sack && person_('sack'); if (sack) root.add(new THREE.Mesh(sack, vcMat));
  root.scale.setScalar(o.scale || 1);
  return { root, body, arms, legs, tail: null, ball: null };
}
function makePerson(o) {
  if (o.model) { const p = packedPerson(o); if (p) return p; }
  const root = new THREE.Group();
  const body = new THREE.Group(); root.add(body);
  const sit = o.pose === 'sit';
  const B = [];
  B.push(P_(new THREE.CapsuleGeometry(.25 * o.w, .34, 6, 12), o.coat, 0, .45, 0));
  B.push(P_(new THREE.CylinderGeometry(.27 * o.w, .3 * o.w, .14, 12), o.coat2 || o.coat, 0, .2, 0));
  B.push(P_(new THREE.SphereGeometry(.2, 18, 14), 0xe9b89d, 0, .97, 0));
  if (o.face) {
    B.push(P_(new THREE.SphereGeometry(.034, 6, 5), 0x111111, -.075, 1.0, -.17)); B.push(P_(new THREE.SphereGeometry(.034, 6, 5), 0x111111, .075, 1.0, -.17));
    B.push(P_(new THREE.SphereGeometry(.06, 8, 6), 0xd98a78, 0, .94, -.2));
    B.push(P_(new THREE.SphereGeometry(.17, 12, 8), 0x5a3a2a, 0, .88, -.06, 0, 0, 0, 1, .55, 1)); // stubble/beard
  }
  if (o.pack) {
    B.push(P_(new THREE.BoxGeometry(.44, .46, .22), 0xb8986a, 0, .5, .26));
    B.push(P_(new THREE.BoxGeometry(.45, .2, .08), 0x9a7a4e, 0, .67, .37, .1));
    B.push(P_(new THREE.BoxGeometry(.3, .16, .07), 0xa58457, 0, .36, .39));
    B.push(P_(new THREE.BoxGeometry(.06, .5, .04), 0x6d5534, -.15, .58, -.2)); B.push(P_(new THREE.BoxGeometry(.06, .5, .04), 0x6d5534, .15, .58, -.2));
  }
  if (o.scarf) B.push(P_(new THREE.TorusGeometry(.17, .07, 7, 16), o.scarf, 0, .8, 0, Math.PI / 2));
  if (!o.knit) {
    B.push(P_(new THREE.SphereGeometry(.215, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), o.hat, 0, 1.0, 0));
    B.push(P_(new THREE.CylinderGeometry(.22, .225, .1, 16), o.hat2 || o.hat, 0, 1.03, 0));
  }
  if (sit) {
    for (const s of [-1, 1]) {
      B.push(P_(new THREE.CapsuleGeometry(.1 * o.w, .44, 4, 8), o.pants, s * .12, .08, -.3, Math.PI / 2));
      B.push(P_(new THREE.BoxGeometry(.16, .17, .26), 0x3a2618, s * .12, .08, -.62));
    }
  }
  const bodyMesh = new THREE.Mesh(merge(B), vcMat); body.add(bodyMesh);
  if (o.knit) {
    const hat = new THREE.Mesh(new THREE.SphereGeometry(.225, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), knitMat); hat.position.y = 1.0; body.add(hat);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(.232, .235, .11, 20, 1, true), new THREE.MeshStandardMaterial({ color: 0xf1ede2, roughness: 1 })); band.position.y = 1.03; body.add(band);
    const pom = new THREE.Mesh(new THREE.IcosahedronGeometry(.09, 1), new THREE.MeshStandardMaterial({ color: 0xf4f1e8, roughness: 1, flatShading: true })); pom.position.y = 1.25; body.add(pom);
  }
  const legs = [];
  if (!sit) {
    for (const s of [-1, 1]) {
      const lg = new THREE.Group(); lg.position.set(s * .13, .12, 0);
      lg.add(new THREE.Mesh(merge([P_(new THREE.CapsuleGeometry(.11 * o.w, .48, 4, 8), o.pants, 0, -.36, 0), P_(new THREE.BoxGeometry(.17, .17, .3), 0x3a2618, 0, -.72, -.05)]), vcMat));
      root.add(lg); legs.push(lg);
    }
    body.position.y = 0;
  }
  const arms = [];
  for (const s of [-1, 1]) {
    const a = new THREE.Group(); a.position.set(s * .31 * o.w, .66, 0);
    a.add(new THREE.Mesh(merge([P_(new THREE.CapsuleGeometry(.085 * o.w, .32, 4, 8), o.coat, 0, -.22, 0), P_(new THREE.SphereGeometry(.085, 8, 6), o.mitt || 0x2b2b2b, 0, -.45, 0)]), vcMat));
    a.rotation.x = sit ? 1.05 : 0; a.rotation.z = s * .12;
    body.add(a); arms.push(a);
  }
  let tail = null;
  if (o.scarf) {
    tail = new THREE.Group(); tail.position.set(.09, .8, .14);
    tail.add(new THREE.Mesh(merge([P_(new THREE.BoxGeometry(.13, .46, .035), o.scarf, 0, -.22, 0), P_(new THREE.BoxGeometry(.13, .05, .04), 0xf0e6d6, 0, -.44, 0)]), vcMat));
    body.add(tail);
  }
  let ball = null;
  if (o.ball) { ball = new THREE.Mesh(new THREE.SphereGeometry(.11, 10, 8), sbMat); ball.position.y = -.5; arms[1].add(ball); }
  if (o.sack) {
    const sack = new THREE.Mesh(merge([P_(new THREE.SphereGeometry(.38, 12, 10), 0x8a6a42, 0, .25, .75, 0, 0, 0, 1, .9, 1.1), P_(new THREE.CylinderGeometry(.08, .14, .18, 8), 0x7a5a36, 0, .6, .78),
      P_(new THREE.BoxGeometry(.22, .22, .22), 0xc8342b, .18, .55, .6, .3, .4), P_(new THREE.BoxGeometry(.18, .18, .18), 0x2f7d4a, -.2, .5, .65, .2, -.3)]), vcMat);
    root.add(sack);
  }
  root.scale.setScalar(o.scale || 1);
  return { root, body, arms, legs, tail, ball };
}
const sbMat = new THREE.MeshStandardMaterial({ color: 0xf6f8ff, roughness: .6, emissive: 0x3a4466, emissiveIntensity: .25 });

// ---- player (kid)
const player = new THREE.Group(); scene.add(player);
const pInner = new THREE.Group(); player.add(pInner);
const pSledProc = makeSled(); pInner.add(pSledProc);
const kid = makePerson({ pose: 'sit', w: 1, coat: 0x2d5a45, coat2: 0x264b3a, pants: 0x2b2f45, mitt: 0xb5322a, scarf: 0xc0352a, knit: true, pack: true, ball: true, scale: .9 });
kid.root.position.set(0, .36, .1); pInner.add(kid.root);
/* ---- scanned wooden sled (models/sled.js): replaces the hand-built one under the kid ---- */
const SLED = { mesh: null, len: 1.55, flip: false, seat: .38 };
/* ---- the main character: child and wooden sled (models/hero.js, from tools/blender/hero.py). Two meshes, so the child can lean,
   duck and twist on a sled that stays flat. If it fails, the hand-built child and sled above remain. ---- */
const HERO = { on: false, id: null, py: .35, hip: .24, want: null };
const heroList = () => window.HEROES || [];
const heroName = id => (heroList().find(h => h.id === id) || {}).name || '';
const heroSaved = () => { const id = store.get('sj_hero', 'ola'); return heroList().some(h => h.id === id) ? id : 'ola'; };
const heroScripts = {}, heroCache = {};
const loadScript = src => heroScripts[src] || (heroScripts[src] = new Promise((ok, fail) => {
  const el = document.createElement('script'); el.src = src; el.onload = ok; el.onerror = () => { delete heroScripts[src]; el.remove(); fail(new Error('could not load ' + src)); }; document.head.appendChild(el); }));
/* ---- life in the faces and scarves. The characters are single scanned meshes with painted eyes and no bones, so:
   a lid of their own skin colour is drawn over each eye when they blink, and the loose end of the scarf is picked out
   (by colour, behind the neck) and set fluttering in the wind, more the faster you go. ----
   eyes: pixel places in a straight-on close-up of the head (500 px = 2 × half, centred on c): x, y, half width, half height, tilt */
const RIG = {
  ola:    { c: [-.0217, 1.2615, .0041], half: .3035, skin: [248, 157, 118], eyes: [[207, 287, 25, 22, 0], [297, 287, 25, 22, 0]], hair: { hue: [8, 42], sat: [.25, 1], val: [.06, .55] } },
  ingrid: { c: [.0162, 1.0408, .0708], half: .2508, skin: [248, 163, 124], eyes: [[260, 301, 31, 25, 0], [372, 301, 31, 25, 0]], scarf: [28, 56, .6], hair: { hue: [8, 31], sat: [.4, 1], val: [.12, .8] } },
  jonas:  { c: [.0053, 1.0569, .0767], half: .2603, skin: [243, 152, 97], eyes: [[225, 229, 26, 21, 0], [309, 228, 26, 21, 0]], scarf: [-14, 13, .62], hair: { hue: [6, 42], sat: [.2, 1], val: [.05, .5] } },
  soster: { c: [.0099, 1.1615, .0467], half: .2819, skin: [251, 164, 122], eyes: [[237, 272, 28, 22, 9], [323, 259, 28, 22, 9]], scarf: [30, 56, .66], hair: { hue: [24, 52], sat: [.22, .62], val: [.55, 1] } },
  mamma:  { c: [.0110, 1.1102, .0433], half: .2748, skin: [231, 154, 110], eyes: [[241, 261, 26, 15, 8], [334, 248, 26, 15, 8]], scarf: [31, 56, .64], hair: { hue: [8, 32], sat: [.35, 1], val: [.12, .8] } },
};
const rigs = [];
function looseWeights(geo, map, R, pick) {   // 0 where the figure is firm, up to 1 at the tip of a loose scarf end or lock of hair
  const P_ = geo.attributes.position, uv = geo.attributes.uv, n = P_.count, w = new Float32Array(n), img = map && map.image;
  if (!pick || !img || !uv) return w;
  const cv = document.createElement('canvas'), W = cv.width = Math.min(1024, img.width), H = cv.height = Math.min(1024, img.height), cx_ = cv.getContext('2d', { willReadFrequently: true });
  cx_.drawImage(img, 0, 0, W, H); const px = cx_.getImageData(0, 0, W, H).data;
  const [h0, h1] = pick.hue, [smin, smax] = pick.sat, [vmin, vmax] = pick.val, z0 = R.c[2] + pick.back, yTop = R.c[1] + pick.top, yLow = R.c[1] + pick.low;
  const inside = i => P_.getZ(i) > z0 && P_.getY(i) < yTop && P_.getY(i) > yLow;
  const key = (x, y, z) => x + ',' + y + ',' + z, cell = .03, seeds = new Map();
  for (let i = 0; i < n; i++) {
    if (!inside(i)) continue;
    const x = Math.min(W - 1, Math.max(0, Math.floor((((uv.getX(i) % 1) + 1) % 1) * W))), y = Math.min(H - 1, Math.max(0, Math.floor((((uv.getY(i) % 1) + 1) % 1) * H))), o = (y * W + x) * 4;
    const r = px[o] / 255, g = px[o + 1] / 255, b = px[o + 2] / 255, hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo;
    if (hi < vmin || hi > vmax || !hi || d / hi < smin || d / hi > smax) continue;
    let h = !d ? 0 : hi === r ? 60 * ((g - b) / d) : hi === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4); if (h > 180) h -= 360;
    if (h < h0 || h > h1) continue;
    const k = key(Math.floor(P_.getX(i) / cell), Math.floor(P_.getY(i) / cell), Math.floor(P_.getZ(i) / cell)); let l = seeds.get(k); if (!l) seeds.set(k, l = []); l.push(i);
  }
  let zEnd = z0 + .1; for (const l of seeds.values()) for (const i of l) zEnd = Math.max(zEnd, P_.getZ(i));
  for (let i = 0; i < n; i++) {   // everything right next to scarf wool goes with it, or snow flecks and folds would be left behind
    if (!inside(i)) continue;
    const x = P_.getX(i), y = P_.getY(i), z = P_.getZ(i), gx = Math.floor(x / cell), gy = Math.floor(y / cell), gz = Math.floor(z / cell); let near = 0;
    for (let a = -1; a <= 1 && near < 3; a++) for (let b_ = -1; b_ <= 1 && near < 3; b_++) for (let c = -1; c <= 1 && near < 3; c++) for (const j of seeds.get(key(gx + a, gy + b_, gz + c)) || []) if ((P_.getX(j) - x) ** 2 + (P_.getY(j) - y) ** 2 + (P_.getZ(j) - z) ** 2 < .0009 && ++near >= 3) break;
    if (near >= 3) w[i] = sstep(z0, zEnd - .03, z);
  }
  return w;
}
/* a straight-on picture of each eye, taken once. The scanned texture is cut into many small pieces, so the pupils cannot be
   moved in it; in this flat picture they can. Kept as ordinary pixels, so that it survives a lost graphics context. */
const EYE_PIX = 96;
function eyePatches(geo, map, eyes) {
  const rt = new THREE.WebGLRenderTarget(EYE_PIX, EYE_PIX), sc = new THREE.Scene(), flat = new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide, toneMapped: false }), body = new THREE.Mesh(geo, flat);
  body.frustumCulled = false; sc.add(body);
  const data = new Uint8Array(EYE_PIX * 2 * EYE_PIX * 4), one = new Uint8Array(EYE_PIX * EYE_PIX * 4), halves = [];
  const srgb = Array.from({ length: 256 }, (_, i) => { const c = i / 255; return Math.round(255 * (c <= .0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - .055)); });
  const keep = renderer.getRenderTarget(), colour = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
  eyes.forEach((e, k) => {
    const h = e.size.x * 1.4, cam = new THREE.OrthographicCamera(-h, h, h, -h, .01, .36);
    cam.position.set(e.at.x, e.at.y, e.at.z - .3); cam.lookAt(e.at.x, e.at.y, e.at.z); halves.push(h);
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(sc, cam); renderer.readRenderTargetPixels(rt, 0, 0, EYE_PIX, EYE_PIX, one);
    for (let y = 0; y < EYE_PIX; y++) for (let x = 0; x < EYE_PIX; x++) { const a = (y * EYE_PIX + x) * 4, b = (y * EYE_PIX * 2 + k * EYE_PIX + x) * 4; data[b] = srgb[one[a]]; data[b + 1] = srgb[one[a + 1]]; data[b + 2] = srgb[one[a + 2]]; data[b + 3] = one[a + 3]; }
  });
  renderer.setRenderTarget(keep); renderer.setClearColor(colour, alpha); rt.dispose(); flat.dispose();
  const tex = new THREE.DataTexture(data, EYE_PIX * 2, EYE_PIX); tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
  return { tex, halves: new THREE.Vector2(...halves) };
}
function rigHero(mesh, name, map) {
  const R = RIG[name]; if (!R) return;
  const geo = mesh.geometry, mat = mesh.material, unit = R.half / 250;
  const ray = new THREE.Raycaster(), probe = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const eyes = R.eyes.map(([x, y, rx, ry, tilt]) => {
    const ex = R.c[0] - (x - 250) * unit, ey = R.c[1] - (y - 250) * unit;
    ray.set(new THREE.Vector3(ex, ey, -5), new THREE.Vector3(0, 0, 1)); const hit = ray.intersectObject(probe)[0];
    return { at: new THREE.Vector3(ex, ey, hit ? hit.point.z : R.c[2] - .15), size: new THREE.Vector3(rx * unit, ry * unit, tilt * Math.PI / 180) };
  });
  const weights = looseWeights(geo, map, R, R.scarf && { hue: [R.scarf[0], R.scarf[1]], sat: [R.scarf[2], 1], val: [.3, 1], back: .13, top: -.02, low: -.62 });
  geo.setAttribute('aScarf', new THREE.BufferAttribute(weights, 1));
  const locks = looseWeights(geo, map, R, R.hair && { ...R.hair, back: .07, top: .03, low: -.34 });   // the long hair behind the head, not the face or the hat
  for (let i = 0; i < locks.length; i++) locks[i] *= 1 - Math.min(1, weights[i] * 4);
  geo.setAttribute('aHair', new THREE.BufferAttribute(locks, 1));
  let seen = null; try { seen = eyePatches(geo, map, eyes); } catch (e) { console.warn('[rig] the pupils stay still', name, e); }
  const uni = { uGaze: { value: new THREE.Vector2() }, uEyeMap: { value: seen && seen.tex }, uEyeHalf: { value: seen ? seen.halves : new THREE.Vector2(1, 1) }, uTint: { value: mat.color }, uBlink: { value: 0 }, uEyeA: { value: eyes[0].at }, uEyeB: { value: eyes[1].at }, uSizeA: { value: eyes[0].size }, uSizeB: { value: eyes[1].size },
    uLid: { value: new THREE.Color().setRGB(R.skin[0] / 255, R.skin[1] / 255, R.skin[2] / 255, THREE.SRGBColorSpace).multiply(mat.color) }, uWave: { value: 0 }, uWind: { value: .2 } };
  const before = mat.onBeforeCompile, key = mat.customProgramCacheKey.bind(mat);
  mat.onBeforeCompile = (sh, r) => {
    before.call(mat, sh, r); Object.assign(sh.uniforms, uni);
    sh.vertexShader = 'attribute float aScarf, aHair;\nuniform float uWave, uWind;\nvarying vec3 vRig;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vRig = position;
      if (aHair > 0.) {   // the locks lift and ripple, lighter and quicker than the wool and never far
        float h = aHair, a = uWave * 1.23 - position.z * 21. + position.x * 13., b = uWave * .81 + position.y * 24. - position.x * 9.;
        transformed.y += h * (sin(a) * (.004 + .015 * uWind) + uWind * .014);
        transformed.x += h * sin(b) * (.003 + .012 * uWind);
        transformed.z += h * (sin(a * .67 + 2.1) * .008 + .006) * uWind;
      }
      if (aScarf > 0.) {   // a wave that runs out along the wool, biggest at the tip
        float w = aScarf * aScarf, ph = uWave - position.z * 17. - position.x * 5.;
        transformed.y += w * (sin(ph) * (.014 + .045 * uWind) + uWind * .05);
        transformed.x += w * sin(ph * .73 + 1.9) * (.01 + .03 * uWind);
        transformed.z += w * sin(ph * 1.31 + .6) * .012 * uWind;
      }`);
    sh.fragmentShader = `uniform float uBlink; uniform vec3 uEyeA, uEyeB, uSizeA, uSizeB, uLid, uTint; uniform vec2 uGaze, uEyeHalf; uniform sampler2D uEyeMap;\nvarying vec3 vRig;
      vec3 rigGaze(vec3 col, vec3 eye, vec3 size, float half_, float side) {   // the middle of the eye slides, its rim stays where it is
        vec3 d = vRig - eye; if (abs(d.z) > .05 || dot(uGaze, uGaze) < .0004) return col;
        vec2 p = vec2(-d.x, d.y); float c = cos(size.z), s = sin(size.z); vec2 q = vec2(c * p.x + s * p.y, -s * p.x + c * p.y) / size.xy;
        float r = length(q); if (r >= .93) return col;
        float w = 1. - smoothstep(.42, .93, r);
        vec2 from = p - uGaze * size.xy * w, uv = clamp(from / half_ * .5 + .5, .01, .99);
        vec4 seen = texture2D(uEyeMap, vec2((uv.x + side) * .5, uv.y));
        return mix(col, seen.rgb * uTint, (1. - smoothstep(.78, .93, r)) * seen.a);
      }
      vec4 rigLid(vec3 eye, vec3 size) {   // rgb: lid or lash colour, a: how much of it
        vec3 d = vRig - eye; if (abs(d.z) > .06 || uBlink < .02) return vec4(0.);
        float c = cos(size.z), s = sin(size.z); vec2 q = vec2(-d.x, d.y); q = vec2(c * q.x + s * q.y, -s * q.x + c * q.y) / size.xy;
        float in_ = 1. - smoothstep(1.02, 1.2, length(q)); if (in_ <= 0.) return vec4(0.);
        float edge = mix(1.2, -.34, uBlink) + .3 * q.x * q.x * uBlink, under = mix(-1.25, edge, smoothstep(.35, 1., uBlink));
        float cover = max(smoothstep(edge - .08, edge + .08, q.y), 1. - smoothstep(under - .08, under + .08, q.y));
        float lash = (1. - smoothstep(.08, .2, abs(q.y - edge))) * smoothstep(.3, .6, uBlink) * (1. - smoothstep(.85, 1.1, abs(q.x)));
        vec3 skin = uLid * (.93 + .09 * smoothstep(-.6, .7, q.y));
        return vec4(mix(skin, uLid * .13, lash), max(cover, lash) * in_);
      }\n` + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.rgb = rigGaze(rigGaze(diffuseColor.rgb, uEyeA, uSizeA, uEyeHalf.x, 0.), uEyeB, uSizeB, uEyeHalf.y, 1.);
      #ifdef USE_EMISSIVEMAP
      vec3 gazeColour = diffuseColor.rgb;
      #endif
      vec4 lidA = rigLid(uEyeA, uSizeA), lidB = rigLid(uEyeB, uSizeB);
      diffuseColor.rgb = mix(mix(diffuseColor.rgb, lidA.rgb, lidA.a), lidB.rgb, lidB.a);`).replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      #ifdef USE_EMISSIVEMAP
      totalEmissiveRadiance = emissive * gazeColour / uTint;
      #endif
      totalEmissiveRadiance = mix(mix(totalEmissiveRadiance, emissive * lidA.rgb, lidA.a), emissive * lidB.rgb, lidB.a);`);
  };
  mat.customProgramCacheKey = () => key() + '_rig';
  rigs.push({ name, geo, uni, live: !!seen, look: new THREE.Vector2(), glance: rand(.5, 2), next: rand(1, 3), t: -1, twice: false, loose: weights.reduce((a, v) => a + (v > .05), 0), hair: locks.reduce((a, v) => a + (v > .05), 0) });
}
const BLINK_T = .23;   // seconds for one blink
function updateRigs(dt) {
  const wind = calmMotion() ? .1 : clamp((state === 'title' ? 8 : P.speed - 4) / 24, 0, 1.15);
  for (const r of rigs) {
    if (r.t < 0 && (r.next -= dt) <= 0) r.t = 0;
    if (r.t >= 0) {
      r.t += dt; const k = r.t / BLINK_T;
      r.uni.uBlink.value = k >= 1 ? 0 : Math.min(1, Math.sin(Math.PI * k) * 1.35);
      if (k >= 1) { r.t = -1; r.next = !r.twice && Math.random() < .22 ? .12 : rand(1.7, 4.2); r.twice = r.next < .2; }
    }
    // the eyes: mostly straight ahead, with quick little glances to the sides, and a blink now and then goes with them
    if (r.live && (r.glance -= dt) <= 0) {
      const away = r.look.lengthSq() === 0 && Math.random() < .75;
      if (away) r.look.set((Math.random() < .5 ? -1 : 1) * rand(.11, .2), rand(-.06, .09)); else r.look.set(0, 0);
      r.glance = away ? rand(.5, 1.5) : rand(.7, 2.4);
      if (r.t < 0 && Math.random() < .18) r.next = 0;
    }
    r.uni.uGaze.value.lerp(r.look, 1 - Math.exp(-26 * dt));
    r.uni.uWind.value = damp(r.uni.uWind.value, wind, 2.5, dt); r.uni.uWave.value = (r.uni.uWave.value + dt * (5 + 15 * r.uni.uWind.value)) % (Math.PI * 200);
  }
}
function heroParts(id, light) {            // -> { sled, body, seat }, built once and reused
  const key = id + (light ? '_lo' : '');
  return heroCache[key] || (heroCache[key] = (async () => {
    await loadScript(`models/hero_${key}.js`);
    const d = window.HERO_DATA[key], raw = atob(d.glb), buf = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
    const gltf = await new GLTFLoader().parseAsync(buf.buffer, '');
    gltf.scene.updateMatrixWorld(true);
    const part = {};
    gltf.scene.traverse(o => { if (o.isMesh) part[/sled/i.test(o.name + ' ' + (o.parent && o.parent.name)) ? 'sled' : 'kid'] = o; });
    if (!part.kid || !part.sled) throw new Error('model parts missing');
    const make = (src, patch) => {
      const g = src.geometry.clone().applyMatrix4(src.matrixWorld);
      g.translate(0, d.floor, 0); g.rotateY(Math.PI); g.scale(d.scale, d.scale, d.scale);   // runners on the snow, facing downhill (-z)
      const m0 = src.material, aniso = renderer.capabilities.getMaxAnisotropy();
      for (const t of [m0.map, m0.normalMap, m0.roughnessMap]) if (t) t.anisotropy = aniso;
      const mat = new THREE.MeshStandardMaterial({ map: m0.map, normalMap: m0.normalMap || null, roughnessMap: m0.roughnessMap || null, roughness: 1, metalness: 0, side: THREE.DoubleSide, color: new THREE.Color().setRGB(1.12, 1.1, 1.1) });
      mat.emissiveMap = m0.map; mat.emissive.setRGB(0, 0, 0);                // lifted only while choosing a player (pickLight)
      mat.onBeforeCompile = vcLegacy;                                   // the same cool moonlit rim as everything else
      if (GFX) GFX.patchProp(mat, patch);
      const m = new THREE.Mesh(g, mat); m.castShadow = m.receiveShadow = true;
      if (src === part.kid) try { rigHero(m, id, m0.map); } catch (e) { console.warn('[rig]', id, e); }
      return m;
    };
    return { seat: d.seat,
      sled: make(part.sled, { s1: '3.0', s2: '11.0', fuzz: '.12', weave: '.4', snow: 'uSnowK*.5', rime: true, ds: true }),
      body: make(part.kid, { s1: '2.4', s2: '9.0', fuzz: '.35', weave: '.3', snow: 'uSnowK*.25', ds: true }) };
  })().catch(e => { delete heroCache[key]; throw e; }));
}
/* puts a character on the player's sled. Two meshes, so the rider can lean, duck and twist on a sled that stays flat.
   If it cannot be loaded, whatever rides there now stays (at start: the hand-built child and sled). */
async function switchHero(id) {
  HERO.want = id;
  try {
    const p = await heroParts(id, false);
    if (HERO.want !== id) return;                    // a newer choice came while this one was loading
    if (SLED.mesh) pInner.remove(SLED.mesh);
    if (KIDM.pivot) pInner.remove(KIDM.pivot);
    SLED.len = 1; SLED.mesh = p.sled; pInner.add(p.sled); pSledProc.visible = false;
    HERO.py = p.seat + .015;
    const pivot = new THREE.Group(); pivot.position.set(0, HERO.py, HERO.hip); p.body.position.set(0, -HERO.py, -HERO.hip); p.body.rotation.set(0, 0, 0); pivot.add(p.body); pInner.add(pivot);
    KIDM.pivot = pivot; kid.root.visible = false; HERO.on = true; HERO.id = id;
    heroSplash(); dressRivals();
  } catch (e) { console.warn('[hero] could not show', id, e); }
}
/* ---- Meshy props: snowman + stag as instanced kinds, the seated kid as the player ---- */
async function parseB64Mesh(b64) {
  const raw = atob(b64), buf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
  const gltf = await new GLTFLoader().parseAsync(buf.buffer, '');
  let src = null; gltf.scene.traverse(o => { if (o.isMesh && !src) src = o; });
  if (!src) return null;
  src.geometry.computeVertexNormals();
  const map = src.material.map; if (map) { map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = renderer.capabilities.getMaxAnisotropy(); }
  const mat = new THREE.MeshStandardMaterial({ map, roughness: .85, metalness: 0 });
  mat.onBeforeCompile = vcLegacy;
  return { geo: src.geometry, mat };
}
const BRIDGE = { geo: null, mat: null, sc: .95 };
async function loadBridge() {
  if (!window.BRIDGE_GLB) return;
  try {
    const raw = atob(window.BRIDGE_GLB), buf = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
    const gltf = await new GLTFLoader().parseAsync(buf.buffer, '');
    let src = null; gltf.scene.traverse(o => { if (o.isMesh && !src) src = o; }); if (!src) return;
    const m0 = src.material; if (m0.map) { m0.map.colorSpace = THREE.SRGBColorSpace; m0.map.anisotropy = renderer.capabilities.getMaxAnisotropy(); }
    const mat = new THREE.MeshStandardMaterial({ map: m0.map, normalMap: m0.normalMap || null, roughness: .92, metalness: 0, color: new THREE.Color().setRGB(1.05, 1.05, 1.12) });
    mat.onBeforeCompile = sh => {
      sh.vertexShader = 'varying vec3 vWN;\n' + sh.vertexShader.replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n vWN = normalize(mat3(modelMatrix) * objectNormal);');
      sh.fragmentShader = 'varying vec3 vWN;\n' + sh.fragmentShader
        .replace('#include <map_fragment>', '#include <map_fragment>\n diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.93,.95,1.), smoothstep(.55,.8,vWN.y));')
        .replace('#include <opaque_fragment>', '{ float rim=pow(clamp(1.-abs(dot(normal,normalize(vViewPosition))),0.,1.),3.); outgoingLight+=vec3(.3,.42,.85)*rim*.25; }\n#include <opaque_fragment>');
    };
    if (GFX) GFX.patchBridge(mat);
    BRIDGE.geo = src.geometry; BRIDGE.mat = mat;
  } catch (e) { console.warn('[bridge]', e); }
}
async function loadProps() {
  await loadBridge();
  for (const [k, key, cap] of [['snowman', 'SNOWMAN_GLB', 160], ['stag', 'STAG_GLB', 80]]) {
    if (!window[key]) continue;
    try {
      const r = await parseB64Mesh(window[key]); if (!r) continue;
      if (k === 'snowman') r.mat.color.setRGB(1.3, 1.32, 1.4);
      if (GFX) GFX.patchProp(r.mat, k === 'snowman' ? { s1: '1.2', s2: '5.0', fuzz: '.35', weave: '.6', snow: '.25' } : { s1: '2.0', s2: '8.0', fuzz: '.5', weave: '.7', snow: '.55' });
      const im = new THREE.InstancedMesh(r.geo, r.mat, cap); im.count = 0; im.frustumCulled = false; im.castShadow = im.receiveShadow = true; scene.add(im);
      TREES.kinds[k] = [{ g: r.geo, im }];
      if (k === 'stag') { buildCrossers(r.geo, r.mat.map); buildTeams(r.geo, r.mat.map); }
    } catch (e) { console.warn('[props]', k, e); }
  }
  if (window.KID_GLB && !HERO.on) try {
    const r = await parseB64Mesh(window.KID_GLB);
    if (r) {
      r.mat.roughness = .9; if (GFX) GFX.patchProp(r.mat, { s1: '2.4', s2: '9.0', fuzz: '.5', weave: '.55', snow: 'uSnowK*.5' });
      const m = new THREE.Mesh(r.geo, r.mat); m.castShadow = true; m.rotation.y = Math.PI; m.scale.setScalar(1.12);
      const pivot = new THREE.Group(); pivot.position.set(0, .35, .14); pivot.add(m); pInner.add(pivot);
      KIDM.pivot = pivot; kid.root.visible = false;
    }
  } catch (e) { console.warn('[kid]', e); }
}
const KIDM = { pivot: null };
/* ================================================================
   Title splash: a little Christmas diorama built from the real models
================================================================ */
/* ================================================================
   Lens snow, in plain JS.
   Two canvases: far flakes behind the title menu, near ones in front of it. The pointer is an
   elastic magnet. Runs only while the title screen is up.
================================================================ */
const ShopSnow = (() => {
  const MAKS = 1600, FOKUS = 1, PANORER_X = .06, PANORER_Y = .04, FORAN = 1.6, MAKS_FART = 1800, MAKS_UTSLAG = 340, FELT = 8;
  const O = { tetthet: 1, fart: 1, radius: 240, kraft: 1, opasitet: 1, turbulens: 1, dybde: 1, elastisitet: 1, uskarphet: 1 };
  const AVSTANDER = [{ andel: .44, fra: .16, til: .5 }, { andel: .36, fra: .5, til: 1.35 }, { andel: .14, fra: 1.35, til: 3 }, { andel: .06, fra: 3, til: 6 }];
  const VS = `attribute vec2 aPos; attribute float aStr; attribute float aAlfa; attribute float aUskarp; attribute float aStrekk; attribute float aVinkel; attribute float aFro;
uniform vec2 uFlate; uniform float uDpr; uniform float uMaks; varying float vAlfa; varying float vUskarp; varying float vStrekk; varying vec2 vRot; varying float vFro;
void main(){ vec2 c=aPos/uFlate*2.0-1.0; gl_Position=vec4(c.x,-c.y,0.0,1.0); gl_PointSize=min(aStr*uDpr,uMaks); vAlfa=aAlfa; vUskarp=aUskarp; vStrekk=aStrekk; vRot=vec2(cos(aVinkel),sin(aVinkel)); vFro=aFro; }`;
  const FS = `precision mediump float; uniform vec3 uFarge; varying float vAlfa; varying float vUskarp; varying float vStrekk; varying vec2 vRot; varying float vFro;
void main(){ vec2 p=gl_PointCoord*2.0-1.0; p=vec2(vRot.x*p.x-vRot.y*p.y, vRot.y*p.x+vRot.x*p.y); p.x*=vStrekk; float r=length(p); if(r>1.0) discard;
  float th=atan(p.y,p.x); float ujevn=(0.2*sin(3.0*th+vFro*6.283)+0.12*sin(5.0*th+vFro*17.0)+0.07*sin(8.0*th+vFro*31.0))*(1.0-vUskarp);
  float rr=r/(1.0+ujevn); float kjerne=mix(0.5,0.05,vUskarp); float bredde=mix(0.16,0.5,vUskarp); float d=max(rr-kjerne,0.0)/bredde;
  float a=exp(-d*d); a+=exp(-rr*rr*22.0)*0.45*(1.0-vUskarp); a*=1.0-smoothstep(0.86,1.0,r); a=min(a,1.0)*vAlfa; if(a<0.003) discard;
  gl_FragColor=vec4(uFarge*a,a*0.86); }`;
  function lagTegner(lerret, farge) {
    const gl = lerret.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
    if (!gl || gl.isContextLost()) return null;
    const komp = (t, k) => { const sh = gl.createShader(t); gl.shaderSource(sh, k); gl.compileShader(sh); return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null; };
    const vs = komp(gl.VERTEX_SHADER, VS), fs = komp(gl.FRAGMENT_SHADER, FS); if (!vs || !fs) return null;
    const prog = gl.createProgram(); gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null; gl.useProgram(prog);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, MAKS * FELT * 4, gl.DYNAMIC_DRAW);
    for (const [n, sz, st] of [['aPos', 2, 0], ['aStr', 1, 2], ['aAlfa', 1, 3], ['aUskarp', 1, 4], ['aStrekk', 1, 5], ['aVinkel', 1, 6], ['aFro', 1, 7]]) {
      const pl = gl.getAttribLocation(prog, n); gl.enableVertexAttribArray(pl); gl.vertexAttribPointer(pl, sz, gl.FLOAT, false, FELT * 4, st * 4);
    }
    const uFlate = gl.getUniformLocation(prog, 'uFlate'), uDpr = gl.getUniformLocation(prog, 'uDpr');
    gl.uniform1f(gl.getUniformLocation(prog, 'uMaks'), gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1]);
    gl.uniform3f(gl.getUniformLocation(prog, 'uFarge'), farge[0] / 255, farge[1] / 255, farge[2] / 255);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0, 0, 0, 0);
    return {
      storrelse: (b, h, dpr) => { lerret.width = Math.round(b * dpr); lerret.height = Math.round(h * dpr); gl.viewport(0, 0, lerret.width, lerret.height); gl.uniform2f(uFlate, b, h); gl.uniform1f(uDpr, dpr); },
      tegn: (data, n) => { gl.clear(gl.COLOR_BUFFER_BIT); if (!n) return; gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, n * FELT)); gl.drawArrays(gl.POINTS, 0, n); },
    };
  }
  const lerret = $('snoBak'), lerretForan = $('snoForan');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return { start() {}, stop() {} };
  const beroring = matchMedia('(hover: none), (pointer: coarse)').matches;
  const farge = [255, 255, 255];
  const tBak = lagTegner(lerret, farge), tForan = lagTegner(lerretForan, farge);
  if (!tBak || !tForan) { lerret.style.display = lerretForan.style.display = 'none'; return { start() {}, stop() {} }; }
  const FJAER = 9, DEMPING = 1.6 / Math.max(.25, O.elastisitet);
  const A = () => new Float32Array(MAKS);
  const X = A(), Y = A(), S = A(), D = A(), MX = A(), MY = A(), OX = A(), OY = A(), VX = A(), VY = A(), FASE = A(), FREKVENS = A(), SVAI = A(), ALFA = A(), FORM = A(), VINKEL = A(), FRO = A();
  const TAB = [X, Y, S, D, MX, MY, OX, OY, VX, VY, FASE, FREKVENS, SVAI, ALFA, FORM, VINKEL, FRO];
  const dataBak = new Float32Array(MAKS * FELT), dataForan = new Float32Array(MAKS * FELT);
  let antall = 0, b = 0, h = 0, ramme = 0, sist = 0, kjorer = false;
  const peker = { x: -1e4, y: -1e4, inne: false }, glatt = { x: -1e4, y: -1e4, vx: 0, vy: 0, styrke: 0 }, kamera = { x: 0, y: 0, vx: 0, vy: 0 };
  const velgSkala = () => { let u = Math.random(); for (const a of AVSTANDER) { if (u < a.andel) return a.fra + (a.til - a.fra) * Math.random(); u -= a.andel; } return .3; };
  const uskarpFor = s => (s < FOKUS ? 2.6 * (FOKUS - s) : s < 3 ? 3.6 * (s - FOKUS) : 7.2 + 9 * (s - 3)) * O.uskarphet;
  const margFor = i => { const bort = Math.abs(S[i] - FOKUS), str = D[i] * S[i] + uskarpFor(S[i]) * 1.6; MX[i] = b * PANORER_X * O.dybde * bort * 1.6 + str + 24; MY[i] = h * PANORER_Y * O.dybde * bort * 1.6 + str + 24; };
  const dybdeFor = i => {
    const s = velgSkala() * (beroring ? .85 : 1); S[i] = s; D[i] = 2.2 + Math.random() * 3; FRO[i] = Math.random();
    SVAI[i] = (3 + s * 12) * (.6 + Math.random() * .8);
    ALFA[i] = (s < .5 ? .55 + Math.random() * .35 : s < 1.35 ? .8 + Math.random() * .2 : s < 3 ? .75 + Math.random() * .25 : .5 + Math.random() * .25) * O.opasitet;
    FORM[i] = 1 + Math.random() * .22; VINKEL[i] = Math.random() * Math.PI; margFor(i);
  };
  const plasser = (i, top) => { X[i] = -MX[i] + Math.random() * (b + 2 * MX[i]); Y[i] = top ? -MY[i] - Math.random() * 80 : -MY[i] + Math.random() * (h + 2 * MY[i]); OX[i] = OY[i] = VX[i] = VY[i] = 0; FASE[i] = Math.random() * Math.PI * 2; FREKVENS[i] = .3 + Math.random() * .7; };
  const sorter = () => { const rk = Array.from({ length: antall }, (_, i) => i).sort((p, q) => S[p] - S[q]); for (const T of TAB) T.set(Float32Array.from(rk, i => T[i])); };
  const malOpp = () => {
    const gb = b, gh = h; b = innerWidth; h = innerHeight; if (!b || !h) return;
    const dpr = Math.min(devicePixelRatio || 1, 2); tBak.storrelse(b, h, dpr); tForan.storrelse(b, h, dpr);
    const mal = Math.round(Math.min(MAKS, Math.max(120, ((b * h) / 10000) * 5.8 * O.tetthet * (beroring ? .5 : 1))));
    if (gb && gh) for (let i = 0; i < antall; i++) { X[i] *= b / gb; Y[i] *= h / gh; margFor(i); }
    for (let i = antall; i < mal; i++) { dybdeFor(i); plasser(i, false); }
    antall = Math.max(antall, mal); sorter();
  };
  const steg = t => {
    ramme = requestAnimationFrame(steg);
    const dt = sist ? Math.min(.05, (t - sist) / 1000) : 0; sist = t; if (!dt || !b) return;
    const tid = t / 1000, aktiv = peker.inne && !beroring;
    if (aktiv) {
      if (glatt.x < -5e3) { glatt.x = peker.x; glatt.y = peker.y; }
      const k = 1 - Math.exp(-14 * dt), nx = glatt.x + (peker.x - glatt.x) * k, ny = glatt.y + (peker.y - glatt.y) * k;
      glatt.vx = (nx - glatt.x) / dt; glatt.vy = (ny - glatt.y) / dt; glatt.x = nx; glatt.y = ny;
    } else glatt.vx = glatt.vy = 0;
    glatt.styrke += ((aktiv ? 1 : 0) - glatt.styrke) * (1 - Math.exp(-(aktiv ? 7 : 2.5) * dt));
    const pekerfart = Math.hypot(glatt.vx, glatt.vy);
    const driftX = Math.sin(tid * .11) * .35 + Math.sin(tid * .043 + 2) * .25, driftY = Math.sin(tid * .07 + 1) * .2;
    const malX = aktiv ? (glatt.x / b) * 2 - 1 : driftX * (beroring ? 1.6 : 1), malY = aktiv ? (glatt.y / h) * 2 - 1 : driftY;
    kamera.vx += ((malX - kamera.x) * 24 - kamera.vx * 6.2) * dt; kamera.vy += ((malY - kamera.y) * 24 - kamera.vy * 6.2) * dt;
    kamera.x += kamera.vx * dt; kamera.y += kamera.vy * dt;
    const panX = -kamera.x * b * PANORER_X * O.dybde, panY = -kamera.y * h * PANORER_Y * O.dybde;
    const vind = (Math.sin(tid * .17) * .6 + Math.sin(tid * .051 + 1.3) * .4) * 16 * O.turbulens, kast = Math.max(0, Math.sin(tid * .07 + .8)) ** 4 * 55 * O.turbulens;
    let nB = 0, nF = 0;
    for (let i = 0; i < antall; i++) {
      const s = S[i]; let x = X[i], y = Y[i]; const par = s - FOKUS, sx = x + OX[i] + panX * par, sy = y + OY[i] + panY * par;
      if (glatt.styrke > .002) {
        const rek = O.radius * (.5 + .5 * Math.min(s, 2.6)), ax = sx - glatt.x, ay = sy - glatt.y, d2 = ax * ax + ay * ay;
        if (d2 < rek * rek && d2 > .25) {
          const d = Math.sqrt(d2), ux = ax / d, uy = ay / d, naer = 1 - d / rek, f = glatt.styrke * O.kraft * Math.min(1.5, .15 + .85 * s) * dt;
          const kR = 22 + 10 * Math.min(s, 3), kj = d < kR ? 2600 * (1 - d / kR) : 0, radial = (kj - 950 * naer) * f;
          const bane = 440 * naer * f * (i & 1 ? 1 : -1), drag = 4.2 * naer * f, sveip = pekerfart > 380 ? (pekerfart - 380) * 2 * naer * f : 0;
          VX[i] += ux * (radial + sveip) - uy * bane + glatt.vx * drag; VY[i] += uy * (radial + sveip) + ux * bane + glatt.vy * drag;
          const v = Math.hypot(VX[i], VY[i]); if (v > MAKS_FART) { VX[i] *= MAKS_FART / v; VY[i] *= MAKS_FART / v; }
        }
      }
      VX[i] += (-FJAER * OX[i] - DEMPING * VX[i]) * dt; VY[i] += (-FJAER * OY[i] - DEMPING * VY[i]) * dt; OX[i] += VX[i] * dt; OY[i] += VY[i] * dt;
      const ut = Math.hypot(OX[i], OY[i]); if (ut > MAKS_UTSLAG) { OX[i] *= MAKS_UTSLAG / ut; OY[i] *= MAKS_UTSLAG / ut; }
      FASE[i] += dt * FREKVENS[i];
      const uro = (Math.sin(tid * .35 + y * .0045 + FASE[i]) * 9 + Math.sin(x * .0028 - tid * .21 + FASE[i] * .7) * 6) * O.turbulens;
      const svai = Math.cos(FASE[i]) * SVAI[i] * FREKVENS[i];
      const fx = (vind + kast) * (.3 + .5 * s) + uro * (.4 + .4 * s) + svai, fy = (10 + 40 * Math.min(s, 4.5)) * O.fart + Math.sin(FASE[i] * .5) * 3 * O.turbulens;
      x += fx * dt; y += fy * dt;
      if (y > h + MY[i]) { plasser(i, true); continue; }
      if (x < -MX[i]) x += b + 2 * MX[i]; else if (x > b + MX[i]) x -= b + 2 * MX[i];
      X[i] = x; Y[i] = y;
      const kjD = D[i] * s, smor = uskarpFor(s) * 1.6, str = Math.max(1.6, kjD + smor);
      if (sx < -str || sx > b + str || sy < -str || sy > h + str) continue;
      const usk = smor / str, lys = Math.min(1, Math.max(.14, (kjD + 1.2) / str) ** .8);
      const svx = fx + VX[i], svy = fy + VY[i], naerL = s > 3;
      const strekk = Math.min(1.7, FORM[i] + (naerL ? Math.hypot(svx, svy) / 520 : 0));
      const vinkel = naerL ? Math.atan2(svx, svy) : VINKEL[i] + FASE[i] * (.8 + FRO[i]);
      const glimt = naerL ? 1 : .72 + .28 * Math.sin(FASE[i] * 3.1 + FRO[i] * 9);
      const fr = s >= FORAN, data = fr ? dataForan : dataBak, o = (fr ? nF++ : nB++) * FELT;
      data[o] = sx; data[o + 1] = sy; data[o + 2] = str; data[o + 3] = ALFA[i] * lys * glimt; data[o + 4] = usk; data[o + 5] = strekk; data[o + 6] = vinkel; data[o + 7] = FRO[i];
    }
    tBak.tegn(dataBak, nB); tForan.tegn(dataForan, nF);
  };
  addEventListener('resize', () => { if (kjorer) malOpp(); });
  if (!beroring) addEventListener('pointermove', e => { peker.x = e.clientX; peker.y = e.clientY; peker.inne = true; }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { peker.inne = false; });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelAnimationFrame(ramme); ramme = 0; } else if (kjorer && !ramme) { sist = 0; ramme = requestAnimationFrame(steg); } });
  return {
    start() { if (kjorer) return; kjorer = true; malOpp(); sist = 0; ramme = requestAnimationFrame(steg); },
    stop() { kjorer = false; cancelAnimationFrame(ramme); ramme = 0; tBak.tegn(dataBak, 0); tForan.tegn(dataForan, 0); },
  };
})();
/* ================================================================
   Title splash as a film poster: the five riders in a V formation, flying towards the camera with
   blowing snow swirling round them, big mountains and a sea of cloud behind. Built in a group that is
   turned half a circle, so "forward" for the riders (-z, as on the hill) points at the camera.
================================================================ */
const SPL_VARS = [
  { name: 'Dagsflukt', sky: { top: [.045, .30, .80], mid: [.20, .52, .93], hor: [.74, .88, 1.0] }, sunD: [-.34, .40, .85], sunC: [1, .93, .78], sunK: 1, star: 0, aur: 0, cloud: 1,
    haze: [.72, .86, 1], hz: [.42, .22, .06], rock: [.16, .22, .38], snowD: [.30, .44, .80], snowL: [.9, .94, .98], sea: [.80, .88, 1],
    light: { hemi: 0x9cc4ff, gnd: 0xdfeaff, hi: 1.7, key: 0xfff0d8, ki: 3.4, exp: 1.0, fog: 0xbcd8ff }, rimC: 0xffe3b8,
    cam: { r: 6.6, rT: 7.2, rP: 9.8, fov: 58, fovP: 72, roll: .11, ly: 4.5, lyP: 5.1, cy: -1.9, shake: 1 }, fly: { pitch: -.1, jump: .12, bank: .2, sway: .5, yaw: .1 }, snow: 1, whirl: 1 },
  { name: 'Gullstup', sky: { top: [.08, .12, .42], mid: [.62, .34, .52], hor: [1.0, .70, .38] }, sunD: [-.15, .12, .98], sunC: [1, .74, .42], sunK: 2.2, star: 0, aur: 0, cloud: 1,
    haze: [1, .66, .46], hz: [.5, .3, .1], rock: [.22, .15, .30], snowD: [.46, .32, .56], snowL: [1, .85, .66], sea: [1, .78, .62],
    light: { hemi: 0xffb890, gnd: 0x9a6a7a, hi: 1.3, key: 0xffc080, ki: 4.2, exp: 1.0, fog: 0xffc090 }, rimC: 0xffa860,
    cam: { r: 5.2, rT: 5.7, rP: 7.6, fov: 70, fovP: 80, roll: .17, ly: 3.9, lyP: 4.5, cy: -2.6, shake: 1.6 }, fly: { pitch: -.3, jump: .15, bank: .26, sway: .6, yaw: .12 }, snow: 1.2, whirl: 1.5 },
  { name: 'Nattjakt', sky: { top: [.01, .02, .09], mid: [.04, .10, .30], hor: [.16, .30, .55] }, sunD: [-.45, .55, .70], sunC: [.75, .85, 1], sunK: .9, star: 1, aur: 1, cloud: .3,
    haze: [.10, .20, .42], hz: [.45, .3, .2], rock: [.05, .08, .20], snowD: [.12, .20, .45], snowL: [.62, .78, 1], sea: [.22, .36, .62],
    light: { hemi: 0x5f86d8, gnd: 0x1c2a5a, hi: 1.25, key: 0xb8d0ff, ki: 2.6, exp: 1.1, fog: 0x1c3060 }, rimC: 0xffb070,
    cam: { r: 6.4, rT: 6.9, rP: 9.4, fov: 60, fovP: 74, roll: .08, ly: 4.6, lyP: 5.2, cy: -2.0, shake: .8 }, fly: { pitch: -.08, jump: .12, bank: .2, sway: .5, yaw: .1 }, snow: 1, whirl: 1.2 },
  { name: 'Storm', sky: { top: [.28, .34, .46], mid: [.46, .54, .66], hor: [.74, .80, .88] }, sunD: [-.3, .35, .88], sunC: [.9, .95, 1], sunK: .35, star: 0, aur: 0, cloud: 1,
    haze: [.70, .76, .86], hz: [.55, .4, .34], rock: [.20, .24, .32], snowD: [.40, .46, .58], snowL: [.88, .92, .98], sea: [.86, .9, .96],
    light: { hemi: 0xa8b8d4, gnd: 0xc8d2e4, hi: 1.5, key: 0xe8eeff, ki: 2.6, exp: 1.0, fog: 0xaebbd0 }, rimC: 0xdbe6ff,
    cam: { r: 5.8, rT: 6.3, rP: 8.6, fov: 64, fovP: 76, roll: .14, ly: 4.2, lyP: 4.9, cy: -1.8, shake: 2.4 }, fly: { pitch: -.16, jump: .16, bank: .26, sway: .7, yaw: .12 }, snow: 2.4, whirl: 1.6 },
  { name: 'Fjærflukt', feather: true, sky: { top: [.05, .32, .82], mid: [.22, .56, .95], hor: [.78, .90, 1.0] }, sunD: [-.34, .40, .85], sunC: [1, .93, .78], sunK: 1, star: 0, aur: 0, cloud: 1,
    haze: [.72, .86, 1], hz: [.42, .22, .06], rock: [.16, .22, .38], snowD: [.30, .44, .80], snowL: [.9, .94, .98], sea: [.80, .88, 1],
    light: { hemi: 0xa8ccff, gnd: 0xe6efff, hi: 1.8, key: 0xfff2dc, ki: 3.4, exp: 1.0, fog: 0xbcd8ff }, rimC: 0xffe3b8,
    cam: { r: 12, rT: 12.8, rP: 14.5, fov: 56, fovP: 70, roll: .06, ly: 2.6, lyP: 3.2, cy: -2.1, shake: .6 }, fly: { pitch: -.04, jump: 0, bank: .06, sway: 0, yaw: .05 }, snow: 1, whirl: 1.1 },
  { name: 'Skredet', cliff: true, flow: 1.7, magic: true, sky: { top: [.012, .025, .10], mid: [.04, .10, .32], hor: [.17, .31, .58] }, sunD: [-.25, .34, .9], sunC: [.7, .82, 1], sunK: .55, star: 1, aur: .95, cloud: .3,
    haze: [.10, .20, .42], hz: [.30, .2, .15], rock: [.05, .07, .16], snowD: [.07, .12, .30], snowL: [.46, .62, .95], sea: [.2, .34, .6], cLo: [.10, .15, .36], cHi: [.55, .68, 1],
    light: { hemi: 0x5f86d8, gnd: 0x1c2a5a, hi: 1.15, key: 0xb8d0ff, ki: 2.5, exp: 1.12, fog: 0x14284e, bloom: .95 }, rimC: 0xffb070, warmC: 0xff9a50,
    cam: { r: 8.6, rT: 9.2, rP: 12, fov: 66, fovP: 76, roll: .07, ly: 6.2, lyP: 7.4, cy: -2.6, shake: 1.2 }, fly: { pitch: -.45, jump: .06, bank: .2, sway: .3, yaw: .08 }, snow: 2.3, whirl: 1.7 },
  { name: 'Vinterkveld', cliff: true, meadow: true, bg: 'art/bg.jpg', flow: 3.1, magic: true, sky: { top: [.012, .025, .10], mid: [.04, .10, .32], hor: [.17, .31, .58] }, sunD: [-.5, .3, .8], sunC: [1, .7, .45], sunK: .9, star: 1, aur: .35, cloud: .3,
    haze: [.10, .20, .42], hz: [.30, .2, .15], rock: [.05, .07, .16], snowD: [.07, .12, .30], snowL: [.46, .62, .95], sea: [.2, .34, .6], cLo: [.10, .15, .36], cHi: [.55, .68, 1],
    light: { hemi: 0x4f73c8, gnd: 0x3a5290, hi: .95, key: 0xa8c4ff, ki: 1.7, exp: 1.0, fog: 0x14284e, bloom: .72 }, rimC: 0xffb070, warmC: 0xff9a50,
    cam: { r: 6.8, rT: 7.2, rP: 9.6, fov: 62, fovP: 74, roll: .03, ly: 3.0, lyP: 3.8, cy: -.2, shake: .6 }, fly: { pitch: -.14, jump: .03, bank: .1, sway: .22, yaw: .05 }, snow: 1.6, whirl: 2.3 },
  { name: 'Key art', art: true, sky: { top: [.05, .32, .82], mid: [.22, .56, .95], hor: [.78, .90, 1.0] }, sunD: [-.34, .40, .85], sunC: [1, .93, .78], sunK: 1, star: 0, aur: 0, cloud: 1,
    haze: [.72, .86, 1], hz: [.42, .22, .06], rock: [.16, .22, .38], snowD: [.30, .44, .80], snowL: [.9, .94, .98], sea: [.80, .88, 1],
    light: { hemi: 0xa8ccff, gnd: 0xe6efff, hi: 1.8, key: 0xfff2dc, ki: 3.4, exp: 1.0, fog: 0xbcd8ff }, rimC: 0xffe3b8,
    cam: { r: 9.8, rT: 10.6, rP: 12.6, fov: 56, fovP: 70, roll: .06, ly: 3.1, lyP: 3.6, cy: -2.1, shake: .6 }, fly: { pitch: -.04, jump: 0, bank: .06, sway: 0, yaw: .05 }, snow: .5, whirl: .4 },
];
const splUrl = new URLSearchParams(location.search).get('splash');
let SPL_V = Math.min(SPL_VARS.length - 1, Math.max(0, (parseInt(splUrl || store.get('sj_splash', '7'), 10) || 1) - 1));
const SV = () => SPL_VARS[SPL_V];
const SPL = { ok: false, c: new THREE.Vector3(0, 2600, 9000), lights: [], t: 0, in: 0, on: false, riders: [], ids: '', px: 0, py: 0, tx: 0, ty: 0, U: null, snow: null };
const SPL_SLOTS = [[0, 0, 0], [-2.5, .45, 2.1], [2.5, .2, 2.6], [-5, 1.05, 4.5], [5, .8, 5.1]];   // [sideways, up, behind] in the group's own space
let POSTER_LIGHT = SPL_VARS[SPL_V].light;
const SPL_MOON = new THREE.Vector3(-15, 22, 22);   // key light from the camera's side, high and to the left, so the faces are lit
const spl2w = (x, y, z, out) => out.set(SPL.c.x - x, SPL.c.y + y, SPL.c.z - z);   // the group is turned half a circle
function heroSplash() { splashDress(); }
function splashDress() {   // whoever you chose rides in front; the others fill the V in list order
  const list = heroList(); if (!SPL.ok || !list.length || SV().art) return;
  const mine = HERO.want || heroSaved(), order = [mine, ...list.map(h => h.id).filter(i => i !== mine)].slice(0, SPL.riders.length);
  const key = order.join(',') + (HERO.on ? '+' : ''); if (key === SPL.ids) return; SPL.ids = key;
  SPL.riders.forEach((r, i) => {
    const id = order[i]; r.root.visible = false; if (!id) return;
    if (r.id === id && r.fine) { r.root.visible = true; return; }
    r.id = id; r.fine = false; const tok = r.tok = (r.tok || 0) + 1;
    const wear = (p, fine) => {
      if (r.tok !== tok || (r.fine && !fine)) return;
      r.fine = fine; r.lean.clear();
      const sled = new THREE.Mesh(p.sled.geometry, p.sled.material), body = new THREE.Mesh(p.body.geometry, p.body.material), pivot = new THREE.Group();
      pivot.position.set(0, p.seat + .015, HERO.hip); body.position.set(0, -(p.seat + .015), -HERO.hip); pivot.add(body);
      for (const m of [sled, body]) m.castShadow = true;
      r.lean.add(sled, pivot); r.pivot = pivot; r.root.visible = true;
    };
    heroParts(id, true).then(p => wear(p, false)).catch(e => console.warn('[splash]', id, e));
    heroParts(id, false).then(p => wear(p, true)).catch(e => console.warn('[splash]', id, e));
  });
  $('credits').textContent = 'Med ' + list.map(h => h.name).join(' · ');
}
function buildSplash() {
  const g = new THREE.Group(); g.position.copy(SPL.c); g.rotation.y = Math.PI; scene.add(g);
  const srgb = (r, gg, b) => new THREE.Color().setRGB(r, gg, b, THREE.SRGBColorSpace);
  const noteChunks = '\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n';
  // ---- sky: a deep blue that turns pale at the horizon, with the sun behind and to the left of the riders ----
  const V = SV(), v3 = a => new THREE.Vector3(a[0], a[1], a[2]);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 20), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vD; void main(){ vD=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `varying vec3 vD; uniform float uT, uSunK, uStar, uAur, uCloud; uniform vec3 uTop, uMid, uHor, uSunC, uSunD;
      float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
      float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1)),f.x),f.y); }
      void main(){ vec3 d=normalize(vD); float y=max(d.y,0.);
        vec3 c=mix(uHor,uMid,smoothstep(0.,.22,y)); c=mix(c,uTop,smoothstep(.2,.78,y));
        float s=max(dot(d,normalize(uSunD)),0.);
        c+=uSunC*(pow(s,500.)*1.6+pow(s,60.)*.22+pow(s,8.)*.07)*uSunK;
        vec2 q=d.xz/(d.y+.28)*2.2; float cl=vn(q*1.3+uT*.004)*.55+vn(q*3.1-uT*.006)*.3+vn(q*7.)*.15; cl=smoothstep(.56,.9,cl)*smoothstep(.0,.2,d.y)*(1.-smoothstep(.5,.9,d.y))*.55*uCloud;
        c=mix(c,mix(uHor,vec3(1.),.7)*(.9+.2*s),cl);
        if(uStar>0.){ vec2 sp=d.xz/(d.y+.1)*70.; vec2 cell=floor(sp), f=fract(sp)-.5; float r=h(cell); vec2 off=(vec2(h(cell+7.3),h(cell+3.1))-.5)*.6; float dd=length(f-off); float tw=.6+.4*sin(uT*2.+r*40.); c+=vec3(.9,.95,1.)*step(.982,r)*smoothstep(.1+.08*h(cell+1.7),.0,dd)*smoothstep(.0,.3,d.y)*tw*1.4*(1.-cl); }
        if(uAur>0.){ float a=vn(vec2(d.x*5.+uT*.05,d.y*9.))*.6+vn(vec2(d.x*11.-uT*.08,d.y*20.))*.4; float band=exp(-pow((d.y-.34)*4.2,2.))*smoothstep(.0,.3,d.y); c+=mix(vec3(.1,1.,.5),vec3(.5,.3,1.),smoothstep(.3,.8,d.y+a*.2))*band*(.25+.9*a)*.55*uAur; }
        c=mix(c,uHor,smoothstep(0.,-.1,d.y));
        gl_FragColor=vec4(pow(c,vec3(2.2)),1.); ${noteChunks} }`,
    uniforms: { uT: { value: 0 }, uSunK: { value: V.sunK }, uStar: { value: V.star }, uAur: { value: V.aur }, uCloud: { value: V.cloud }, uTop: { value: v3(V.sky.top) }, uMid: { value: v3(V.sky.mid) }, uHor: { value: v3(V.sky.hor) }, uSunC: { value: v3(V.sunC) }, uSunD: { value: v3(V.sunD) } } }));
  dome.renderOrder = -10; dome.frustumCulled = false; g.add(dome); SPL.dome = dome;
  if (V.bg) {   // a painted night panorama behind everything: stars, snowy peaks and mist
    SPL.bgLoaded = false; const tex = new THREE.TextureLoader().load(V.bg, () => { SPL.bgLoaded = true; }, undefined, () => { SPL.bgLoaded = true; }); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const bgm = new THREE.Mesh(new THREE.PlaneGeometry(980, 326), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, uniforms: { uMap: { value: tex }, uK: { value: 1.0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
      fragmentShader: `varying vec2 vUv; uniform sampler2D uMap; uniform float uK; void main(){ vec4 c=texture2D(uMap,vUv); float a=smoothstep(1.,.8,vUv.y)*smoothstep(0.,.07,vUv.y); gl_FragColor=vec4(c.rgb*uK,a);${noteChunks} }` }));
    bgm.rotation.y = Math.PI; bgm.position.set(0, 128, 318); bgm.renderOrder = -9; bgm.frustumCulled = false; g.add(bgm); SPL.bgm = bgm;
  }
  const sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(1.2, 1.0, .7), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true }));
  sun.scale.setScalar(240 * V.sunK ** .5); sun.material.color.setRGB(V.sunC[0] * 1.2 * V.sunK ** .5, V.sunC[1] * 1.0 * V.sunK ** .5, V.sunC[2] * .7 * V.sunK ** .5); sun.position.copy(v3(V.sunD).normalize().multiplyScalar(800)); g.add(sun);
  // ---- mountains: three faceted ridges, sunlit snow on top, blue haze with distance ----
  const hash = (x, y, s) => { const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
  const vnoise = (x, y, s) => { const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    return hash(xi, yi, s) * (1 - u) * (1 - v) + hash(xi + 1, yi, s) * u * (1 - v) + hash(xi, yi + 1, s) * (1 - u) * v + hash(xi + 1, yi + 1, s) * u * v; };
  const ridged = (x, y, s) => { let a = 0, f = 1, w = .55; for (let i = 0; i < 5; i++) { a += w * (1 - Math.abs(vnoise(x * f, y * f, s) * 2 - 1)); f *= 2.05; w *= .48; } return a; };
  const L = new THREE.Vector3(-.5, .55, -.68).normalize(), tmp = new THREE.Vector3(), col = new THREE.Color();
  const ridge = (z, W, D, amp, sc, seed, haze, y0) => {
    const gm = new THREE.PlaneGeometry(W, D, Math.round(W / 6), 14).rotateX(-Math.PI / 2), p = gm.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), zz = p.getZ(i), edge = 1 - Math.pow(Math.abs(zz) / (D / 2), 2.2);
      p.setY(i, Math.pow(ridged(x * sc, zz * sc * 1.7 + seed * 9, seed), 1.9) * amp * (.35 + .65 * edge) * (.55 + .8 * Math.min(1, Math.abs(Math.sin(x * .0035 + seed)) + .25))); }
    const ng = gm.toNonIndexed(); ng.computeVertexNormals();
    const np = ng.attributes.position, nn = ng.attributes.normal, cs = new Float32Array(np.count * 3);
    for (let i = 0; i < np.count; i++) {
      tmp.set(nn.getX(i), nn.getY(i), nn.getZ(i)); const lit = Math.max(0, tmp.dot(L)), hN = np.getY(i) / amp;
      const snow = THREE.MathUtils.smoothstep(hN + (tmp.y - .55) * .9, .3, .62);
      const rr = (V.rock[0] + .42 * lit) * .8, rg = (V.rock[1] + .42 * lit) * .8, rb = (V.rock[2] + .36 * lit) * .8;
      const sr = V.snowD[0] + (V.snowL[0] - V.snowD[0]) * lit, sg = V.snowD[1] + (V.snowL[1] - V.snowD[1]) * lit, sb = V.snowD[2] + (V.snowL[2] - V.snowD[2]) * lit;
      let r = rr + (sr - rr) * snow, gg = rg + (sg - rg) * snow, b = rb + (sb - rb) * snow;
      r += (V.haze[0] - r) * haze; gg += (V.haze[1] - gg) * haze; b += (V.haze[2] - b) * haze;
      col.setRGB(r, gg, b, THREE.SRGBColorSpace); cs[i * 3] = col.r; cs[i * 3 + 1] = col.g; cs[i * 3 + 2] = col.b;
    }
    ng.setAttribute('color', new THREE.BufferAttribute(cs, 3));
    const m = new THREE.Mesh(ng, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false })); m.position.set(0, y0, z); m.frustumCulled = false; g.add(m); return m;
  };
  if (!V.bg) { ridge(560, 2600, 200, 150, .0042, 3, V.hz[0], -78); ridge(390, 2200, 170, 125, .0052, 7, V.hz[1], -76); ridge(250, 1700, 130, 92, .0068, 11, V.hz[2], -72); }
  // ---- sea of cloud under the peaks ----
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(3400, 2400).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, uniforms: { uT: { value: 0 }, uSea: { value: v3(V.sea) } },
    vertexShader: 'varying vec2 vP; void main(){ vP=position.xz; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `varying vec2 vP; uniform float uT; uniform vec3 uSea;
      float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
      float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1)),f.x),f.y); }
      void main(){ vec2 p=vP*.004+vec2(uT*.002,0.); float n=vn(p)*.5+vn(p*2.3+4.)*.3+vn(p*5.1-2.)*.2; float a=smoothstep(.38,.72,n);
        float d=length(vP-vec2(0.,200.)); a*=smoothstep(260.,560.,d)*.8;
        vec3 c=mix(uSea,mix(uSea,vec3(1.),.6),smoothstep(.45,.8,n)); gl_FragColor=vec4(pow(c,vec3(2.2)),a); ${noteChunks} }` }));
  sea.position.set(0, -46, 600); sea.visible = !V.bg; sea.renderOrder = -4; sea.frustumCulled = false; g.add(sea); SPL.sea = sea;
  // ---- five riders ----
  SPL.fe = null; SPL.avU = null;
  if (V.feather) {
    const W = 1024, H = 300, cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g2 = cv.getContext('2d'), cy = H / 2, base = 70, tip = W - 16;
    let sd = 5; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
    const prof = t => Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, t)) ** .78), .8) * (1 - .22 * t);
    g2.lineCap = 'round';
    for (const side of [-1, 1]) {   // soft body under the barbs so the vane reads as one surface
      g2.beginPath(); g2.moveTo(base, cy);
      for (let x = base; x <= tip; x += 8) g2.lineTo(x, cy + side * prof((x - base) / (tip - base)) * H * .42);
      g2.lineTo(tip, cy); g2.closePath(); g2.fillStyle = 'rgba(244,249,255,.62)'; g2.fill();
    }
    for (let x = base; x <= tip; x += 1.5) { const t = (x - base) / (tip - base);
      for (const side of [-1, 1]) { const len = prof(t) * H * .47 * (.93 + rnd() * .12), dx = len * (1.1 + .5 * t), a = .34 + rnd() * .3;
        g2.strokeStyle = `rgba(${236 + rnd() * 19 | 0},${244 + rnd() * 11 | 0},255,${a})`; g2.lineWidth = 1 + rnd() * 1.2;
        g2.beginPath(); g2.moveTo(x, cy + side * 3); g2.quadraticCurveTo(x + dx * .45, cy + side * len * .62, x + dx, cy + side * len); g2.stroke(); } }
    for (let k = 0; k < 260; k++) { const x = 6 + rnd() * (base + 90), side = rnd() < .5 ? -1 : 1, len = 14 + rnd() * 54, an = (rnd() - .5) * 1.6;   // fluff near the quill
      g2.strokeStyle = `rgba(255,255,255,${.18 + rnd() * .3})`; g2.lineWidth = 1 + rnd() * 2.2; g2.beginPath(); g2.moveTo(x, cy + side * rnd() * 10); g2.quadraticCurveTo(x + len * .5 * Math.cos(an), cy + side * len * .6, x + len * Math.cos(an) * 1.2, cy + side * len * Math.abs(Math.sin(an) + .5)); g2.stroke(); }
    g2.strokeStyle = 'rgba(255,248,232,1)'; g2.lineWidth = 5; g2.beginPath(); g2.moveTo(0, cy); g2.lineTo(tip + 6, cy); g2.stroke();
    g2.strokeStyle = 'rgba(210,222,244,.9)'; g2.lineWidth = 1.6; g2.beginPath(); g2.moveTo(0, cy + 2); g2.lineTo(tip, cy + 2); g2.stroke();
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const fg = new THREE.PlaneGeometry(15, 3.9, 48, 8).rotateX(-Math.PI / 2), fp = fg.attributes.position;
    for (let i = 0; i < fp.count; i++) { const x = fp.getX(i), z = fp.getZ(i); fp.setY(i, -Math.pow(x / 7.5, 2) * .35 - Math.pow(z / 1.95, 2) * .22 + Math.max(0, x / 7.5 - .55) * .5); }
    fg.computeVertexNormals();
    const fm = new THREE.Mesh(fg, new THREE.MeshStandardMaterial({ map: tex, alphaTest: .14, transparent: true, side: THREE.DoubleSide, roughness: .95, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: .3 }));
    fm.scale.x = -1; fm.rotation.x = .62; const fe = new THREE.Group(); fe.add(fm); fe.rotation.z = -.2; g.add(fe); SPL.fe = fe;
  }
  if (V.cliff) {
    const paint = (ng, fn) => { ng.computeVertexNormals(); const np = ng.attributes.position, nn = ng.attributes.normal, cs = new Float32Array(np.count * 3);
      for (let i = 0; i < np.count; i++) { tmp.set(nn.getX(i), nn.getY(i), nn.getZ(i)); const c = fn(tmp, np.getX(i), np.getY(i), np.getZ(i)); col.setRGB(c[0], c[1], c[2], THREE.SRGBColorSpace); cs[i * 3] = col.r; cs[i * 3 + 1] = col.g; cs[i * 3 + 2] = col.b; }
      ng.setAttribute('color', new THREE.BufferAttribute(cs, 3)); return new THREE.Mesh(ng, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false })); };
    const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    // a real mountainside: a steep run climbing to a sharp, rocky summit with ridges running down from the top
    const sm = THREE.MathUtils.smoothstep, SL = V.meadow ? .16 : .5;
    const pyr = (x, z, cx, cz, rx, rz, hgt, seed) => { const dx = (x - cx) / rx, dz = (z - cz) / rz, r = Math.hypot(dx, dz); if (r >= 1) return 0; const an = Math.atan2(dx, dz),
        arete = 1 + .32 * Math.sin(an * 4 + seed) + .18 * Math.sin(an * 9 + seed * 2.3) + .1 * Math.sin(an * 17 + seed * 4.1), base = Math.pow(1 - r, 1.3) * hgt * arete,
        gully = (ridged(Math.cos(an) * r * 7 + seed, Math.sin(an) * r * 7, 17) - .5), crag = (ridged(x * .11 + seed, z * .11, 21) - .5);
      const kk = V.meadow ? hgt / 330 : 1; return Math.max(0, base + (1 - r) * gully * 130 * kk + Math.pow(1 - r, .6) * crag * 48 * kk); };
    const tY = (x, z) => { const m = sm(z, 18, 210), big = Math.pow(ridged(x * .012 + 3, z * .014, 6), 2.1) * (V.bg ? 10 : V.meadow ? 28 : 190) * m, mid = (ridged(x * .04, z * .04, 8) - .5) * 16 * sm(z, 10, 130),
      bump = (vnoise(x * .33, z * .33, 3) - .5) * 1.0 * sm(z, 4, 28);
      const peak = V.bg ? 0 : V.meadow ? pyr(x, z, -112, 200, 90, 70, 72, 1.7) + pyr(x, z, 108, 210, 96, 72, 84, 4.4) + pyr(x, z, 0, 275, 140, 60, 55, 7.4) : pyr(x, z, 0, 218, 96, 72, 330, 1.7) + pyr(x, z, -118, 176, 64, 56, 190, 4.2) + pyr(x, z, 112, 196, 70, 58, 215, 7.4);
      const lane = V.meadow ? sm(Math.abs(x), 13, 38) : 1;   // the run itself is perfectly smooth; only the sides roll
      return z * SL + (big + mid + bump) * lane + peak; };
    const TS = isTouch ? [200, 150] : [320, 240];
    const tg = new THREE.PlaneGeometry(620, 340, TS[0], TS[1]).rotateX(-Math.PI / 2).translate(0, 0, 125), tp = tg.attributes.position;
    for (let i = 0; i < tp.count; i++) tp.setY(i, tY(tp.getX(i), tp.getZ(i)));
    const smooth = sm;
    g.add(paint(tg.toNonIndexed(), (n, x, y, z) => { const lit = Math.max(0, n.dot(L)), steep = 1 - n.y, streak = ridged(x * .13, z * .035 + 3, 12), grain = ridged(x * .22, z * .22, 5),
        rockA = smooth(steep + (streak - .5) * .7 + (ridged(x * .05, z * .05, 12) - .5) * .3, .2, .46);
      const snowC = mix(V.snowD, V.snowL, lit * .95 + .05), rg = (grain - .5) * .16, rockC = [V.rock[0] + .06 + lit * .46 + rg, V.rock[1] + .07 + lit * .44 + rg, V.rock[2] + .11 + lit * .36 + rg * .8];
      let base = mix(snowC, rockC, rockA); const relH = y - z * SL, fogA = .55 * Math.exp(-Math.pow((relH - 10) / 22, 2)) * sm(z, 50, 140);   // mist hugging the foot of the mountain
      base = mix(base, [V.haze[0] * 1.15, V.haze[1] * 1.15, V.haze[2] * 1.12], Math.max(fogA, Math.min(.16, Math.pow(Math.max(0, z - 120) / 420, 1.3))));
      const dim = 1 - .3 * smooth(z, 120, 250); return [base[0] * dim, base[1] * dim, base[2] * (dim + .03)]; }));
    SPL.tY = tY;
    { const ng = new THREE.PlaneGeometry(150, 262, 110, isTouch ? 130 : 180).rotateX(-Math.PI / 2).translate(0, 0, 101), /* the lit snow reaches the top of the run (z 232), where the riders set off; it stopped at z 100 and the crest above was bare blue mist */ nq = ng.attributes.position;
      for (let i = 0; i < nq.count; i++) nq.setY(i, tY(nq.getX(i), nq.getZ(i)) + .04);
      ng.computeVertexNormals();
      const gm = new THREE.MeshStandardMaterial({ color: V.meadow ? 0x5d76b8 : 0xdfe8ff, roughness: .92 }); gm.onBeforeCompile = snowLegacy; if (GFX) GFX.patchGround(gm);
      const near = new THREE.Mesh(ng, gm); near.receiveShadow = true; near.renderOrder = 1; g.add(near); SPL.near = near; }
    const trk = new THREE.Group(), tm = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(V.snowD[0] * (V.meadow ? .55 : .8), V.snowD[1] * (V.meadow ? .6 : .8), V.snowD[2] * (V.meadow ? .8 : .9), THREE.SRGBColorSpace), transparent: true, opacity: V.meadow ? .9 : .75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, fog: false });
    SPL.edgeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(.72, .84, 1, THREE.SRGBColorSpace), transparent: true, opacity: .62, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, fog: false });
    (V.meadow ? [[0, -1.9], [-2.7, .3], [2.7, .45], [-5.3, 2.1], [5.1, 2.4]] : [[0, -1], [-2.6, .6], [2.6, 1.2], [-5.2, 2.4], [5.2, 3.2]]).forEach(([ux, z0]) => { for (const sd of (V.meadow ? [-.5, .5] : [-.34, .34])) {
      const pts = [], idx = [], K = 46; for (let k = 0; k <= K; k++) { const z = z0 + k * 1.6, x = ux + sd + Math.sin(z * .16 + ux) * .35 * Math.min(1, k / 8);
        for (const w of (V.meadow ? [-.13, .13] : [-.07, .07])) pts.push(x + w, tY(x, z) + (V.meadow ? .07 : .14), z); if (k < K) { const a = k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
      const tgm = new THREE.BufferGeometry(); tgm.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); tgm.setIndex(idx); const tmesh = new THREE.Mesh(tgm, tm); tmesh.frustumCulled = false; trk.add(tmesh);
      if (V.meadow) { const p2 = [], i2 = []; for (let k = 0; k <= K; k++) { const z = z0 + k * 1.6, x = ux + sd + Math.sin(z * .16 + ux) * .35 * Math.min(1, k / 8) + Math.sign(sd) * .3; for (const w of [-.07, .07]) p2.push(x + w, tY(x, z) + .09, z); if (k < K) { const a = k * 2; i2.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
        const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.Float32BufferAttribute(p2, 3)); eg.setIndex(i2); const em2 = new THREE.Mesh(eg, SPL.edgeMat); em2.frustumCulled = false; trk.add(em2); } } });
    trk.renderOrder = 2; g.add(trk); SPL.trk = trk;
    plantForest(); loadPosterFirs();
    // the avalanche: a wall of billowing powder rolling over the slope towards the edge
    const quad = new THREE.PlaneGeometry(1, 1), ig = new THREE.InstancedBufferGeometry(); ig.index = quad.index; ig.attributes.position = quad.attributes.position; ig.attributes.uv = quad.attributes.uv;
    const N = isTouch ? 230 : 380, as = new Float32Array(N * 4); for (let i = 0; i < N * 4; i++) as[i] = Math.random();
    ig.setAttribute('aS', new THREE.InstancedBufferAttribute(as, 4)); ig.instanceCount = N;
    const av = new THREE.Mesh(ig, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, uniforms: { uT: (SPL.avU = { value: 0 }), uSunC: { value: v3(V.sunC) }, uHaze: { value: v3(V.haze) }, uLo: { value: v3(V.cLo || [.46, .48, .72]) }, uHi: { value: v3(V.cHi || [1, .95, .86]) } },
      vertexShader: `attribute vec4 aS; uniform float uT; varying vec2 vUv; varying float vH; varying float vA2;
        void main(){ bool low=aS.w<.3; float d=pow(aS.z,1.5)*(low?10.:95.); float x=(aS.y-.5)*200.;
          float fz=17.+5.*sin(x*.06+uT*.35)+3.*sin(x*.17-uT*.5); float z=fz+d-(low?7.*aS.x:0.); float surf=max(z,0.)*.5;
          float h=low?1.5+aS.x*7.:4.+d*(.3+.3*aS.x)+aS.x*8.;
          vec3 ch=vec3(sin(uT*.9+aS.x*40.),cos(uT*.7+aS.z*20.)*.6,sin(uT*.6+aS.y*25.))*(1.2+aS.w*3.);
          vec3 p=vec3(x+ch.x,surf+h+ch.y,z+ch.z); float sz=low?7.+aS.x*10.:13.+22.*aS.x+d*.2;
          vH=clamp(h/60.,0.,1.); vA2=(low?.5:.88)*(.7+.3*aS.w); vUv=uv;
          vec4 mv=viewMatrix*modelMatrix*vec4(p,1.); mv.xy+=(position.xy)*sz; gl_Position=projectionMatrix*mv; }`,
      fragmentShader: `varying vec2 vUv; varying float vH; varying float vA2; uniform vec3 uSunC, uHaze, uLo, uHi;
        float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
        float vn(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1)),f.x),f.y); }
        void main(){ vec2 q=vUv*2.-1.; float r=length(q); float n=vn(q*3.+vH*9.)*.6+vn(q*7.)*.4; float a=smoothstep(1.,.5,r+(n-.5)*.55)*vA2; if(a<.01) discard;
          float lump=vn(q*5.+vH*17.)*.6+vn(q*11.-3.)*.4; vec3 shade=mix(uLo,uHi,smoothstep(.0,.45,vH))*(.5+.62*vUv.y)*(.82+.3*(1.-vUv.x))*(.62+.6*lump); vec3 c=mix(shade,uSunC,.26*smoothstep(.4,1.,vH)*lump)*(.8+.3*n)+vec3(.12,.1,.08)*smoothstep(.55,.95,r)*vUv.y; c=mix(c,uHaze,.06);
          gl_FragColor=vec4(pow(c,vec3(2.2)),a); ${noteChunks} }` }));
    av.frustumCulled = false; av.renderOrder = 4; av.visible = !V.meadow; g.add(av);
  }
  SPL.bows = [];
  if (V.meadow) { const bgm = new THREE.SphereGeometry(1, 18, 10), bm2 = new THREE.MeshStandardMaterial({ color: 0xe4ecff, roughness: .85 }); bm2.onBeforeCompile = snowLegacy; if (GFX) GFX.patchGround(bm2);
    /* the smooth snow bow waves looked like loose pillows on the snow, so none are made */ }
  SPL.cshadows = [];
  { const stex = canvasTex(128, 128, (g2, w, h) => { const gr = g2.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2); gr.addColorStop(0, 'rgba(4,8,30,.95)'); gr.addColorStop(.45, 'rgba(4,8,30,.5)'); gr.addColorStop(1, 'rgba(4,8,30,0)'); g2.fillStyle = gr; g2.fillRect(0, 0, w, h); }, false);
    for (let i = 0; i < 5; i++) { const m = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 3.1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: stex, transparent: true, depthWrite: false, opacity: .34, fog: false })); m.renderOrder = 2; m.visible = false; g.add(m); SPL.cshadows.push(m); } }
  SPL.riders = SPL_SLOTS.map((s, i) => { const root = new THREE.Group(), lean = new THREE.Group(); root.add(lean); root.visible = false; g.add(root); return { root, lean, slot: s, ph: i * 1.9, id: '', fine: false, tok: 0 }; });
  // ---- blowing snow: whirls trailing every sled, and a field of drifting flakes all round ----
  const PV = `attribute vec4 aS; uniform float uT, uK, uMode, uB, uFlow, uSpray; uniform vec3 uSled[5]; varying vec3 vTint; varying float vA; varying float vSz; varying vec2 vDir; varying float vLen;
    void main(){ vec3 p; float sz, al; vTint=vec3(.95,.97,1.);
      if(uMode<.5){ int k=int(floor(aS.x*5.)); vec3 b=vec3(0.);
        for(int i=0;i<5;i++) if(i==k) b=uSled[i];
        float t=fract(aS.y+uT*(.32+.22*aS.w)); float side=(aS.z<.5?-1.:1.)*.36;
        p=b+vec3(side+(aS.w-.5)*(.5+2.4*t)+sin(uT*3.+aS.z*40.)*.14*t, -.2+t*(.45+2.2*aS.w)-t*t*1.3, .5+t*(1.4+7.*aS.z));
        sz=(.06+.1*aS.w)*(1.+t*2.8)*(1.+uB*1.2)*uSpray; al=min(1.,smoothstep(0.,.05,t)*pow(1.-t,1.3)*.75*(1.+uB*.9)*min(1.4,uSpray)); }
      else if(uMode>1.5){ int k=int(floor(aS.x*5.)); vec3 b=vec3(0.);
        for(int i=0;i<5;i++) if(i==k) b=uSled[i];
        float t=fract(aS.y+uT*(.85+.55*aS.w)); float tt=t*.95; float side=(aS.z-.5)*1.1;
        float vz=-(2.0+3.8*aS.w), vx=(aS.z-.5)*3.4+side*.6, vy=1.5+2.6*aS.w*aS.w;
        p=b+vec3(side+vx*tt, -.2+vy*tt-4.6*tt*tt, -1.95+vz*tt); p.y=max(p.y,b.y-.22);
        sz=.028+.06*aS.w*aS.w*aS.w+.012*aS.z; al=smoothstep(0.,.04,t)*pow(1.-t,1.1)*.9; }
      else { vec3 box=vec3(70.,34.,150.); vec3 q=vec3(aS.x,aS.y,aS.z)*box; q+=vec3(-4.,-1.2,(26.+aS.w*14.)*uFlow)*uT*(.7+.6*aS.w);
        q+=vec3(sin(uT*.35+aS.y*40.),cos(uT*.28+aS.x*33.),sin(uT*.22+aS.z*27.))*(.8+aS.w*2.4);
        q=mod(q,box); p=q-vec3(40.,22.,18.); sz=.05+.30*aS.w*aS.w; al=.35+.6*aS.w; }
      vec3 vel=uMode<.5?vec3(0.,0.,14.):vec3(-4.,-1.2,(26.+aS.w*14.)*uFlow);
      vec4 mv=viewMatrix*modelMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv; float d=max(-mv.z,.5);
      vec4 g2=projectionMatrix*viewMatrix*modelMatrix*vec4(p+vel*.05,1.); vec2 sd=g2.xy/g2.w-gl_Position.xy/gl_Position.w; vDir=length(sd)>1e-5?normalize(sd):vec2(0.,1.); vLen=(uMode<.5||uMode>1.5)?0.:clamp(length(sd)*uK*.9/ max(sz*uK/d,1.),0.,1.); if(!(vLen>=0.&&vLen<=1.)||g2.w<.01||gl_Position.w<.01) vLen=0.; if(!(abs(vDir.x)<=1.&&abs(vDir.y)<=1.)) vDir=vec2(0.,1.);
      gl_PointSize=clamp(sz*uK/d*(1.+vLen*((uMode<.5||uMode>1.5)?0.:3.2)),1.,190.); vA=al*smoothstep(1.5,5.,d)*(1.-smoothstep(120.,190.,d)); vSz=gl_PointSize; }`;
  const PF = `varying vec3 vTint; varying float vA; varying float vSz; varying vec2 vDir; varying float vLen; void main(){ vec2 q=gl_PointCoord*2.-1.; q.y=-q.y; vec2 u=vec2(dot(q,vDir),dot(q,vec2(-vDir.y,vDir.x))); float k=1.+vLen*5.; u.x*=1.; float r=u.x*u.x/(1.)+u.y*u.y*k*k*.9; r=min(r,u.x*u.x+u.y*u.y*k*k); if(!(r<=1.)) discard; float a=(1.-r)*(1.-r)*vA;
    gl_FragColor=vec4(pow(vTint,vec3(2.2)),a*(vSz>18.?.6:.95)); ${noteChunks} }`;
  SPL.U = { uSpray: { value: V.meadow ? 1.7 : 1 }, uFlow: { value: V.flow || 1 }, uB: { value: 0 }, uT: { value: 0 }, uK: { value: 800 }, uSled: { value: Array.from({ length: 5 }, () => new THREE.Vector3()) } };
  const mkPoints = (n, mode, big) => { const gm = new THREE.BufferGeometry(), a = new Float32Array(n * 4), pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 4] = Math.random(); a[i * 4 + 1] = Math.random(); a[i * 4 + 2] = Math.random(); a[i * 4 + 3] = Math.random(); }
    gm.setAttribute('position', new THREE.BufferAttribute(pos, 3)); gm.setAttribute('aS', new THREE.BufferAttribute(a, 4));
    const mt = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, vertexShader: PV, fragmentShader: PF, uniforms: Object.assign({ uMode: { value: mode } }, SPL.U) });
    const pt = new THREE.Points(gm, mt); pt.frustumCulled = false; pt.renderOrder = 6; g.add(pt); return pt; };
  mkPoints(Math.round((isTouch ? 1000 : 1700) * V.whirl), 0); if (V.meadow) mkPoints(isTouch ? 450 : 800, 2); mkPoints(Math.round((isTouch ? 600 : 1100) * V.snow), 1);
  SPL.group = g; SPL.ok = true; SPL.seed = Math.random() * 100;
  SPL.lights = [{ p: new THREE.Vector3(SPL.c.x - 6, SPL.c.y + 5, SPL.c.z - 11), i: V.meadow ? 70 : 160, c: V.rimC }, { p: new THREE.Vector3(SPL.c.x + (V.magic ? -4 : 6), SPL.c.y + (V.magic ? 2.5 : 2), SPL.c.z + (V.magic ? 9 : 12)), i: V.meadow ? 55 : V.magic ? 110 : 40, c: V.warmC || 0xbcd8ff }];
  if (V.meadow) SPL.lights.push({ p: new THREE.Vector3(SPL.c.x + 9, SPL.c.y + 2.6, SPL.c.z + 8), i: 30, c: 0x7399ff },   // soft cool fill from the other side of the key
    { p: new THREE.Vector3(SPL.c.x, SPL.c.y + .25, SPL.c.z + 3.5), i: 20, c: 0x9db8ff },   // light bounced up off the snow
    { p: new THREE.Vector3(SPL.c.x + 7, SPL.c.y + 5.5, SPL.c.z - 12), i: 55, c: 0xffc27a });   // second warm rim from the tree side
  if (!SPL.hooked) addEventListener('pointermove', e => { SPL.tx = e.clientX / innerWidth * 2 - 1; SPL.ty = e.clientY / innerHeight * 2 - 1; }, { passive: true });
  SPL.hooked = true; SPL.ids = ''; splashDress(); renderSplashPick();
}
const _splW = new THREE.Vector3();
const POSTER_FIRS = { ok: false, busy: false, kinds: {} };
async function loadPosterFirs() {   // the title's own, denser snowy firs (tools/blender/firs_poster.py)
  if (POSTER_FIRS.ok || POSTER_FIRS.busy) return; POSTER_FIRS.busy = true;
  try {
    await loadScript(isTouch ? 'models/firs_poster_lo.js' : 'models/firs_poster.js');
    const raw = atob(isTouch ? window.POSTER_FIRS_LO_GLB : window.POSTER_FIRS_GLB), buf = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
    const gltf = await new GLTFLoader().parseAsync(buf.buffer, ''); gltf.scene.updateMatrixWorld(true);
    for (const root of gltf.scene.children) { const parts = []; root.traverse(o => { if (o.isMesh) { const tm = treeMat(o.material); if (/snow/i.test(o.material.name)) { tm.defines = tm.defines || {}; tm.defines.POSTER_SNOW = 1; tm.needsUpdate = true; } parts.push({ g: o.geometry.clone().applyMatrix4(o.matrixWorld), m: tm }); } }); POSTER_FIRS.kinds[root.name] = parts; }
    POSTER_FIRS.ok = true; plantForest();
  } catch (e) { console.warn('[poster firs]', e); POSTER_FIRS.busy = false; }
}
function addFrame(fo, K, own) {   // foreground: big snowy firs at the edges, a hanging lantern, a snowy fence
  if (!SPL.tY || !SV().magic) return; const tY = SPL.tY;
  const MD = SV().meadow, LN = n => isTouch ? (n === 'PosterTall' ? 'PosterTallLo' : n === 'PosterWide' ? 'PosterWideLo' : n === 'PosterMid' ? 'PosterMidLo' : n) : n; if (own && !MD) (MD ? [[-12.5, -2, 12, 'PosterTall'], [-19, 5, 15, 'PosterWide'], [-9.5, 7, 9.5, 'PosterMid'], [13, -2, 12, 'PosterWide'], [20, 5, 15, 'PosterTall'], [10, 8, 9, 'PosterMid']] : [[-11.5, -4.5, 17, 'PosterTall'], [-17, 2.5, 21, 'PosterWide'], [12.5, -4, 16, 'PosterWide'], [18, 3, 20, 'PosterTall'], [-8.8, -9, 11, 'PosterMid']]).forEach(([x, z, h, nm], i) => {
    const tg = new THREE.Group(); for (const p of K[LN(nm)] || []) tg.add(new THREE.Mesh(p.g, p.m)); tg.scale.set(h * .95, h, h * .95); tg.position.set(x, tY(x, z) - .3, z); tg.rotation.y = i * 1.7; fo.add(tg); if (MD) SPL.frameItems.push({ g: tg, x, z0: z, h, s0: tg.scale.clone() }); });
  if (MD) return;
  const wood = new THREE.MeshStandardMaterial({ color: 0x3a2616, roughness: .9 }), snowM = new THREE.MeshStandardMaterial({ color: 0xdfeaff, roughness: .85 }), box = (w, h, d, m, x, y, z) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); fo.add(b); return b; };
  for (let k = 0; k < 4; k++) { const x = -7.8 + k * 1.5, z = -6.4 + k * .35, y = tY(x, z); box(.32, 1.5, .32, wood, x, y + .55, z); box(.44, .16, .44, snowM, x, y + 1.36, z); }
  for (const hy of [.5, 1.0]) { const x = -5.3, z = -5.9, y = tY(x, z); const r = box(5, .14, .16, wood, x, y + hy, z); r.rotation.z = -.04; box(5, .07, .2, snowM, x, y + hy + .1, z).rotation.z = -.04; }
  const lx = -7.6, lz = -3.4, ly = tY(lx, lz) + 7.4; const br = box(5, .22, .22, wood, lx - 2.2, ly + 1.3, lz); br.rotation.z = .05;
  box(.03, 1.1, .03, wood, lx, ly + .75, lz); const body = new THREE.Mesh(new THREE.BoxGeometry(.5, .75, .5), new THREE.MeshStandardMaterial({ color: 0x241810, roughness: .6, metalness: .4 })); body.position.set(lx, ly - .1, lz); fo.add(body);
  const gl = new THREE.Mesh(new THREE.BoxGeometry(.38, .6, .38), new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(3, 2.1, .9), toneMapped: false })); gl.position.set(lx, ly - .1, lz); fo.add(gl);
  const lh = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(2.4, 1.5, .6), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false })); lh.scale.setScalar(6.5); lh.position.set(lx, ly - .1, lz); lh.renderOrder = 8; fo.add(lh);
  const pl = new THREE.PointLight(0xffa850, 160, 22, 1.5); pl.position.set(lx + .8, ly - .3, lz + .5); fo.add(pl);
}
function addMagic() {   // fairy lights on the firs, a great tree of light inside the avalanche, and a swirl of golden dust
  if (!SPL.group || !SPL.tY) return; const V = SV(); if (!V.magic) return;
  if (SPL.magic) SPL.group.remove(SPL.magic); const mg = SPL.magic = new THREE.Group(); SPL.group.add(mg);
  const tY = SPL.tY, pal = [[2.6, 1.7, .7], [2.6, 1.3, .5], [2.8, 2.1, 1.1], [2.5, 1.0, .6]];
  const mk = (pos, col, size) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const p = new THREE.Points(g, new THREE.PointsMaterial({ map: glowTex, size, sizeAttenuation: true, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })); p.frustumCulled = false; p.renderOrder = 7; mg.add(p); return p; };
  // the great tree
  { const pos = [], col = [], GX = V.meadow ? -40 : 52, GZ = V.meadow ? 90 : 104, gy = tY(GX, GZ) - .3, gh = V.meadow ? 42 : 34; for (let q = 0; q < 2000; q++) { const t = Math.pow(q / 2000, .8), an = q * 2.4, r = (1 - t) * gh * .27 + .15, c = pal[q % 4];
      pos.push(GX + Math.cos(an) * r, gy + 2 + t * (gh - 2), GZ + Math.sin(an) * r); col.push(c[0], c[1], c[2]); }
    SPL.treeLights = []; for (let g3 = 0; g3 < 3; g3++) { const p3 = [], c3 = []; for (let q = g3; q < pos.length / 3; q += 3) { p3.push(pos[q * 3], pos[q * 3 + 1], pos[q * 3 + 2]); c3.push(col[q * 3] * .78, col[q * 3 + 1] * .6, col[q * 3 + 2] * .42); } const tp = mk(p3, c3, V.meadow ? .66 : 1.1); tp.userData.ph = g3 * 2.09; SPL.treeLights.push(tp); }
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(1.5, .85, .4), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: V.meadow ? .42 : .55, fog: false })); halo.scale.set(V.meadow ? 58 : 52, V.meadow ? 70 : 66, 1); halo.position.set(GX, gy + gh * .45, GZ - 3); halo.renderOrder = 6; mg.add(halo);
    const star = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(3, 2.3, 1.2), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false })); star.scale.setScalar(V.meadow ? 20 : 9); star.position.set(GX, gy + gh + 1.5, GZ); star.renderOrder = 8; mg.add(star); SPL.star = star; }
  { const vp = [], vc = []; for (let q = 0; q < 260; q++) { const x = (V.meadow ? -40 : 52) + (Math.random() - .5) * 80, z = (V.meadow ? 88 : 100) + Math.random() * 30; vp.push(x, tY(x, z) + .8 + Math.random() * 2.2, z); const w = Math.random() < .8 ? [2.6, 1.6, .6] : [2.2, 2.2, 2.4]; vc.push(w[0], w[1], w[2]); }
    mk(vp, vc, V.meadow ? .38 : .9); }   // the village lights round its foot
  // golden dust spiralling round the riders
  { const pos = [], col = []; for (let q = 0; q < 520; q++) { const t = q / 520, an = t * 9.5 * Math.PI, rad = 3.2 + 3.4 * Math.sin(t * Math.PI) + (Math.random() - .5) * .5;
      const x = Math.cos(an) * rad * 1.35, z = 5 + t * 40 + Math.sin(an) * 2.5; pos.push(x, tY(x, z) + 1.2 + (Math.sin(an * .5) + 1) * 2.4 + (Math.random() - .5) * .3, z - 20); col.push(2.4, 1.6, .6); }
    const sw = mk(pos, col, V.meadow ? .2 : .42); sw.position.z = 20; SPL.swirl = sw; }
  // fairy lights on the near firs
  if (SPL.treeSpots && SPL.treeSpots.length) { const pos = [], col = [], hot = c => [c[0] * 1.35, c[1] * 1.35, c[2] * 1.35];
    const bm = []; for (const [x, y, z, h, ent] of SPL.treeSpots) for (let q = 0; q < 44; q++) { const t = .08 + .82 * q / 44, an = t * 17 + Math.random() * .5, r = .27 * h * (1 - t) * .98 + .25, c = hot(pal[(Math.random() * 4) | 0]);
      pos.push(x + Math.cos(an) * r, y + t * h, z + Math.sin(an) * r); col.push(c[0], c[1], c[2]); if (ent) bm.push({ ent, dx: Math.cos(an) * r, dy: t * h, dz: Math.sin(an) * r }); }
    SPL.bulbMap = bm;
    if (!SPL.scrollOn) for (const side of [-1, 1]) { const row = SPL.treeSpots.filter(p => Math.sign(p[0]) === side).sort((a, b) => a[2] - b[2]);   // garlands from fir to fir
      for (let i = 0; i + 1 < row.length; i++) { const A = row[i], B = row[i + 1]; if (B[2] - A[2] > 22 || B[2] - A[2] < 2) continue;
        for (let q = 0; q <= 26; q++) { const t = q / 26, c = hot(pal[q % 4]); pos.push(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t + (A[3] + B[3]) * .2 - Math.sin(Math.PI * t) * 1.5, A[2] + (B[2] - A[2]) * t); col.push(c[0], c[1], c[2]); } } }
    SPL.bulbs = mk(pos, col, V.meadow ? .3 : .6); }
  // glitter on the snow: three groups that blink out of step
  SPL.glit = []; for (let g = 0; g < 3; g++) { const pos = [], col = []; for (let q = 0; q < 260; q++) { const x = (Math.random() - .5) * 34, z = -4 + Math.random() * 64; pos.push(x, tY(x, z) + .06, z); col.push(2.2, 2.7, 3.4); } const gp = mk(pos, col, V.meadow ? .08 : .14); gp.userData.ph = g * 2.1; SPL.glit.push(gp); }
}
function plantForest() {
  if (!SPL.group || !SPL.tY) return;
  if (SPL.forest) SPL.group.remove(SPL.forest); const fo = SPL.forest = new THREE.Group(); SPL.group.add(fo);
  const tY = SPL.tY, K = POSTER_FIRS.kinds, own = POSTER_FIRS.ok;
  const names = isTouch ? ['PosterTallLo', 'PosterWideLo', 'PosterNarrowLo', 'PosterMidLo'] : ['PosterTall', 'PosterWide', 'PosterMid', 'PosterNarrow', 'PosterOld', 'PosterYoung'], H = { PosterTall: 12, PosterWide: 9.5, PosterMid: 9.5, PosterNarrow: 13, PosterOld: 9, PosterYoung: 5.5, PosterTallLo: 12, PosterWideLo: 9.5, PosterNarrowLo: 13, PosterMidLo: 9.5 }, inst = {};
  const spots = [], items = []; SPL.frameItems = []; SPL.scrollIms = []; let sd = 11; const rr = () => (sd = (sd * 16807) % 2147483647) / 2147483647;
  const LOOP = SV().meadow, NT = isTouch ? 150 : 290;
  for (let k = 0; k < NT; k++) {
    const edge = LOOP && k < (isTouch ? 18 : 36), near = k < (isTouch ? 70 : 130), side = rr() < .5 ? -1 : 1, x = side * (edge ? 10.5 + rr() * 12 : near ? 10.5 + Math.pow(rr(), 1.5) * 40 : 13 + rr() * 80), z = LOOP ? -11 + rr() * 228 : (near ? -5 + rr() * 125 : 18 + rr() * 110), tg = new THREE.Group();
    let viaInst = false;
    if (own) { const nm = names[Math.floor(rr() * names.length)], h = H[nm] * (edge ? 1.15 + rr() * .45 : .75 + rr() * .55), sx = h * (.9 + rr() * .25), sz2 = h * (.9 + rr() * .25); const ent = { x, y: tY(x, z) - .25, z, z0: z, cz: z, cy: tY(x, z) - .25, cs: 1, ry: rr() * 6, sx, sy: h, sz: sz2, near }; (inst[nm] = inst[nm] || []).push(ent); items.push(ent); tg.scale.set(sx, h, sz2); viaInst = true; }
    else if (TREES.kinds && TREES.kinds.big) { for (const p of TREES.kinds[rr() < .62 ? 'big' : 'mid']) tg.add(new THREE.Mesh(p.g, p.im.material)); const sc = 1.5 + rr() * 1.4; tg.scale.set(sc, sc * (1 + rr() * .3), sc); }
    else continue;
    if (!viaInst) { tg.position.set(x, tY(x, z) - .25, z); tg.rotation.y = rr() * 6; fo.add(tg); }
    if (near && own) spots.push([x, tY(x, z) - .25, z, tg.scale.y, items[items.length - 1]]);
  }
  const _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _m = new THREE.Matrix4(), UPY = new THREE.Vector3(0, 1, 0);
  for (const nm in inst) { const list = inst[nm], ims = []; for (const part of K[nm] || []) { const im = new THREE.InstancedMesh(part.g, part.m, list.length); im.frustumCulled = false; ims.push(im); SPL.scrollIms.push(im);
      list.forEach((t, i) => { _q.setFromAxisAngle(UPY, t.ry); _p.set(t.x, t.y, t.z); _s.set(t.sx, t.sy, t.sz); im.setMatrixAt(i, _m.compose(_p, _q, _s)); }); im.instanceMatrix.needsUpdate = true; fo.add(im); } list.forEach((t, i) => { t.ims = ims; t.i = i; }); }
  SPL.scrollOn = !!(SV().meadow && own && !calmMotion()); SPL.scrollItems = items; SPL.scrollZ = SPL.scrollZ || 0;
  SPL.treeSpots = spots; addFrame(fo, K, own); addMagic();
}
function artFrame(rdt) {   // the key art is a finished image: a slow push-in, a little pointer parallax, and a flash when the title lands
  const el = $('posterArt'); if (!el) return; const calm = calmMotion();
  SPL.px += (SPL.tx - SPL.px) * (1 - Math.exp(-3 * rdt)); SPL.py += (SPL.ty - SPL.py) * (1 - Math.exp(-3 * rdt));
  const k = calm ? 1 : Math.min(1, SPL.in / 2.6), e = 1 - Math.pow(1 - k, 3), sc = 1.05 + (1 - e) * .17 + (calm ? 0 : Math.sin(SPL.t * .35) * .004 + Math.min(1, SPL.in / 40) * .012);
  el.style.transform = `translate3d(${calm ? 0 : -SPL.px * 1.1}%, ${calm ? 0 : -SPL.py * .7}%, 0) scale(${sc})`;
  el.style.filter = `brightness(${.25 + .75 * Math.min(1, SPL.in / 1.1)})`;
  if (!SPL.hit && SPL.in > 1.9) { SPL.hit = true; posterFlash(); }
}
function splashReady() {   // the intro only starts when everything it needs has arrived: riders, trees, backdrop
  const V = SV(); if (V.art) return true; if (!SPL.riders.length) return false;
  for (const r of SPL.riders) { if (!r.root.visible) return false; if (!isTouch && !r.fine) return false; }
  if (V.cliff && !POSTER_FIRS.ok) return false;
  if (V.bg && SPL.bgLoaded === false) return false;
  return true;
}
const SplashSong = (() => {   // the theme plays under the title and intro (after the first tap, as browsers require) and fades out when the run starts
  const pick = new URLSearchParams(location.search).get('sang'), langs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || '']);
  let lang = pick === 'no' || pick === 'en' ? pick : store.get('sj_sang', null) || (/^(nb|nn|no)(-|$)/i.test(langs[0] || '') ? 'no' : 'en');   // the player's choice, else Norwegian browsers get the Norwegian song
  const srcOf = l => l === 'no' ? 'sounds/spill/jinglesleigh_tema_no.mp3' : 'sounds/spill/jinglesleigh_tema.mp3';
  const el = new Audio(srcOf(lang)); el.loop = true; el.preload = 'auto'; el.volume = 0;
  const wind = new Audio('sounds/spill/vind.mp3'); wind.loop = true; wind.volume = 0; wind.preload = 'auto';
  const SHOUTS = ['stemme_jonas_woho', 'stemme_mamma_woho', 'stemme_jonas_jippi', 'stemme_mamma_woho', 'stemme_mamma_jippi'].map(n => 'sounds/spill/' + n + '.mp3');
  let on = store.get('sj_tema', true) !== false, target = 0, raf = 0, last = 0, active = false, shoutT = 0, lastShout = -1;
  const shout = () => { shoutT = 0; if (!active || document.hidden) return; let k; do { k = (Math.random() * SHOUTS.length) | 0; } while (k === lastShout); lastShout = k;
    const a = new Audio(SHOUTS[k]); a.volume = .4; a.play().catch(() => {}); shoutT = setTimeout(shout, 6500 + Math.random() * 7000); };
  const blocked = () => store.get('sj_muteChoice', false) && store.get('sj_muted2', true) === true;   // only a sound-off the player chose silences it (the game writes its default too)
  const tick = t => { const dt = Math.min(.1, (t - last) / 1000 || 0); last = t; const k = 1 - Math.exp(-dt * (target ? 1.6 : 3.2)); el.volume = Math.max(0, Math.min(1, el.volume + (target - el.volume) * k));
    if (target === 0 && el.volume < .01) { el.volume = 0; el.pause(); raf = 0; return; } if (Math.abs(target - el.volume) < .004) { raf = 0; return; } raf = requestAnimationFrame(tick); };
  const go = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick); } };
  const api = {
    play() { if (!on || blocked() || document.hidden) return; target = .62; active = true; const p = el.play(); if (p && p.then) p.then(go).catch(() => {}); else go(); if (!shoutT) shoutT = setTimeout(shout, 5200); },
    fadeOut(sec) { target = 0; active = false; clearTimeout(shoutT); shoutT = 0; go(); },
    stop() { target = 0; active = false; clearTimeout(shoutT); shoutT = 0; el.volume = 0; el.pause(); wind.volume = 0; wind.pause(); },
    speed(k) {   // wind under the music grows with how fast the run feels
      const want = active && on && !blocked() ? .04 + .09 * Math.min(1.6, k) : 0;   // present from the first second, then a little more with speed
      if (want > 0 && wind.paused) wind.play().catch(() => {});
      wind.volume = Math.max(0, Math.min(1, wind.volume + (want - wind.volume) * .09)); wind.playbackRate = .9 + .22 * Math.min(1.5, k);
      if (!want && wind.volume < .004 && !wind.paused) wind.pause(); },
    toggle() { on = !on; store.set('sj_tema', on); $('songBtn').setAttribute('aria-pressed', String(on)); if (on) api.play(); else api.fadeOut(); },
    setLang(l) { if (l === lang) return; lang = l; store.set('sj_sang', l); const was = !el.paused; el.pause(); el.src = srcOf(l); el.load(); el.volume = 0;
      if (on && !blocked() && (was || active)) { target = .62; const p = el.play(); if (p && p.then) p.then(go).catch(() => {}); } },
    get lang() { return lang; },
    get on() { return on; },
    get el() { return el; },
  };
  const gesture = e => { if (state !== 'title' || e.target.closest && e.target.closest('#songBtn')) return; api.play(); if (!el.paused) { removeEventListener('pointerdown', gesture); removeEventListener('keydown', gesture); } };
  addEventListener('pointerdown', gesture); addEventListener('keydown', gesture);
  document.addEventListener('visibilitychange', () => { if (document.hidden) { el.pause(); wind.pause(); } else if (state === 'title' && on && !raf) api.play(); });
  return api;
})();
$('songBtn').setAttribute('aria-pressed', String(SplashSong.on)); $('songBtn').onclick = () => SplashSong.toggle();
const renderLang = () => document.querySelectorAll('#langPick button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.l === SplashSong.lang)));
document.querySelectorAll('#langPick button').forEach(b => b.onclick = () => { SplashSong.setLang(b.dataset.l); renderLang(); }); renderLang();
function finishLeave() {
  if (!SPL.leaving) return; SPL.leaving = false; clearTimeout(SPL.leaveTO); document.body.classList.remove('leaving');
  const f = SPL.leaveFn; SPL.leaveFn = null; try { posterFlash(); } catch (e) {} if (f) f();
}
function cinematicStart(fn) {   // the button answers at once, the UI fades, the camera pushes in and the snow rushes before the game takes over
  if (SPL.leaving) return;
  if (state !== 'title' || !SPL.on || !SPL.ok || !SV().cliff || calmMotion()) { fn(); return; }
  SplashSong.fadeOut(); SPL.leaving = true; SPL.leaveT = 0; SPL.leaveFn = fn; document.body.classList.add('leaving'); try { sfx('pickup'); } catch (e) {}
  SPL.leaveTO = setTimeout(finishLeave, 1900);
}
const _scQ = new THREE.Quaternion(), _scP = new THREE.Vector3(), _scS = new THREE.Vector3(), _scM = new THREE.Matrix4(), _scUp = new THREE.Vector3(0, 1, 0);
function updateScroll(rdt) {   // the firs along the run stream past the camera, so the riders feel fast
  { const lk0 = SPL.leaving ? Math.min(1, SPL.leaveT / 1.25) : 0, ramp0 = SPL.in < 2.2 ? 0 : Math.min(1, (SPL.in - 2.2) / 3.2); SplashSong.speed(ramp0 * (1 + 2.2 * lk0)); }
  if (!SPL.scrollOn || !SPL.tY) return;
  const lk = SPL.leaving ? Math.min(1, SPL.leaveT / 1.25) : 0, ramp = SPL.in < 2.2 ? 0 : Math.min(1, (SPL.in - 2.2) / 3.2);
  SPL.scrollZ += 11 * ramp * (1 + 2.2 * lk) * Math.min(rdt, .05);
  const sc = SPL.scrollZ, tY = SPL.tY, ZMIN = -12, L = 232, ZMAX = ZMIN + L;
  for (const t of SPL.scrollItems) {
    const z = (((t.z0 + sc - ZMIN) % L) + L) % L + ZMIN, f = 1; t.cz = z; t.cy = tY(t.x, z) - .25; t.cs = f;
    _scQ.setFromAxisAngle(_scUp, t.ry); _scP.set(t.x, t.cy, z); _scS.set(t.sx * f, t.sy * f, t.sz * f); _scM.compose(_scP, _scQ, _scS); for (const im of t.ims) im.setMatrixAt(t.i, _scM);
  }
  for (const im of SPL.scrollIms) im.instanceMatrix.needsUpdate = true;
  if (SPL.bulbs && SPL.bulbMap) { const a = SPL.bulbs.geometry.attributes.position, arr = a.array; let k = 0; for (const b of SPL.bulbMap) { const e = b.ent; arr[k++] = e.x + b.dx * e.cs; arr[k++] = e.cy + b.dy * e.cs; arr[k++] = e.cz + b.dz * e.cs; } a.needsUpdate = true; }
}
function posterFlash() { const f = $('posterFlash'); if (!f) return; f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); }
function posterReplay() { SPL.hit = false; try { SplashSong.play(); } catch (e) {} const t = $('title'); t.classList.remove('arrive'); void t.offsetWidth; t.classList.add('arrive'); }
function setSplashVariant(i) {
  SPL_V = ((i % SPL_VARS.length) + SPL_VARS.length) % SPL_VARS.length; store.set('sj_splash', String(SPL_V + 1)); POSTER_LIGHT = SV().light;
  if (SPL.group) { scene.remove(SPL.group); SPL.group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material && !o.material.map) o.material.dispose(); }); }
  SPL.ok = false; SPL.riders = []; SPL.ids = ''; SPL.in = 0; buildSplash(); renderSplashPick();
}
function renderSplashPick() { const el = $('splashPick'); if (el) el.innerHTML = SPL_VARS.map((v, i) => `<button class="ghost pv${i === SPL_V ? ' on' : ''}" data-i="${i}">${v.name}</button>`).join(''); }
function splashCam(rdt) {
  SPL.t += rdt; if (!SPL.on) SPL.in = 0; SPL.in += rdt;
  if (!SPL.ready) { SPL.in = 0; SPL.hold = (SPL.hold || 0) + rdt; if (splashReady() || SPL.hold > 18) { SPL.ready = true; SPL.hold = 0; document.body.classList.remove('holding'); posterReplay(); } }
  if (SPL.leaving) { SPL.leaveT += rdt; if (SPL.leaveHold != null) SPL.leaveT = SPL.leaveHold; if (SPL.leaveT >= 1.25) finishLeave(); }
  if (SPL.freeze != null) SPL.in = SPL.freeze;   // test hook: hold the intro at a chosen time
  if (SV().art) { artFrame(rdt); return; }
  splashDress();
  const calm = calmMotion(), portrait = camera.aspect < .8, wide = camera.aspect > 1.7;
  SPL.px += (SPL.tx - SPL.px) * (1 - Math.exp(-3 * rdt)); SPL.py += (SPL.ty - SPL.py) * (1 - Math.exp(-3 * rdt));
  const ease = t => { t = Math.min(1, Math.max(0, t)); return 1 - Math.pow(1 - t, 3); }, easeQ = t => { t = Math.min(1, Math.max(0, t)); return 1 - Math.pow(1 - t, 3.2); }, CL0 = SV().cliff, e = calm ? 1 : CL0 ? easeQ(SPL.in / 5.2) : ease(SPL.in / 4.2);
  const fx = portrait ? .56 : Math.min(1, .62 + camera.aspect * .28); if (SPL.trk) SPL.trk.scale.x = fx; if (SPL.fe) { SPL.fe.scale.set(fx, 1, 1); SPL.fe.position.set(0, -.3 + Math.sin(SPL.t * 1.1) * .06, .5); }
  // the riders: flown in from far behind the camera's view, each one a little later than the last
  SPL.riders.forEach((r, i) => {
    const VV = SV(), fl = VV.feather; let [sx, sy, sz] = r.slot; const cl = VV.cliff; const T = SPL.t, ph = r.ph, ei = calm ? 1 : cl ? easeQ((SPL.in - .08 * i) / 5.4) : ease((SPL.in - .1 * i) / 2.7);
    if (fl) { sx = [0, -2.6, 2.6, -5.2, 5.2][i] * fx; sy = -sx * .2 + .35 + Math.sin(T * 1.1) * .06; sz = Math.abs(sx) * .08; }
    if (cl) { const ux = VV.meadow ? [0, -2.7, 2.7, -5.3, 5.1][i] : [0, -3.1, 3.3, -6.5, 6.8][i]; sx = ux * fx; sz = VV.meadow ? [-1.9, .3, .45, 2.1, 2.4][i] : [-1.8, 1.4, 2.2, 4.8, 5.8][i]; sy = SPL.tY(ux, sz) - .05 + Math.sin(T * 1.3 + ph) * .02; }
    const F = VV.fly, jump = cl ? 0 : Math.max(0, Math.sin(T * .7 + ph * 1.7)) ** 3, sw = Math.sin(T * .8 + ph), vib = 0;
    const LV = SPL.leaving ? Math.pow(Math.min(1, SPL.leaveT / 1.25), 2) : 0;
    let x = sx * (1 + .06 * sw) + sw * F.sway + (1 - ei) * (cl ? (i % 2 ? 5 : -5) * (1 + Math.sin(SPL.in * 3 + i)) : (i % 2 ? 26 : -26)), y = sy + (1 - ei) * (cl ? (110 + 14 * i) * .27 : 9) + jump * .5 + Math.sin(T * 1.6 + ph) * .06 + vib, z = sz - jump * .5 + (1 - ei) * (110 + 14 * i) - LV * .7;
    if (cl) y = SPL.tY(x / Math.max(fx, .01), z) - .05 + Math.sin(T * 1.3 + ph) * .02;   // slides along the snow the whole way in
    r.root.position.set(x, y, z); r.root.scale.setScalar(cl && i === 0 ? 1.85 : 1.55);
    const MV = VV.meadow ? [[0, 0], [.1, .022], [-.07, -.03], [.16, .04], [-.13, -.02]][i] : [0, 0], rock = Math.sin(T * .9 + ph * 2.1) * .012;   // each sled turned and rocking a little differently
    r.root.rotation.set(F.pitch - LV * .12 + jump * F.jump + (1 - ei) * (cl ? 0 : -.3) + vib * 3 + rock, -sw * F.yaw - sx * .02 + MV[0] + (1 - ei) * (cl ? (i % 2 ? .06 : -.06) : (i % 2 ? .3 : -.3)), -sw * F.bank - sx * .03 + MV[1] + rock * 1.3 + (fl ? -.2 : 0) + (1 - ei) * (cl ? (i % 2 ? .08 : -.08) : (i % 2 ? .6 : -.6)));
    if (r.pivot && !calm) { const br = Math.sin(T * 1.65 + ph * 2.3), sh = Math.sin(T * .43 + ph * 3.1); r.pivot.scale.set(1 + br * .004, 1 + br * .008, 1 + br * .004); r.pivot.rotation.set(sh * .014, 0, Math.sin(T * .57 + ph) * .02); }   // breathing, a slow shift of weight
    if (cl && SPL.bows[i]) { const bw = SPL.bows[i], lead = i === 0, half = lead ? 2.25 : 1.85; bw.visible = r.root.visible && !calm && ei > .5; bw.position.set(x - Math.sin(r.root.rotation.y) * half, y - .02, z - Math.cos(r.root.rotation.y) * half); bw.rotation.y = r.root.rotation.y; bw.scale.set((lead ? .7 : .55) * (1 + Math.sin(T * 2.1 + ph) * .05), (lead ? .1 : .08), lead ? .3 : .24); }
    if (cl && SPL.cshadows[i]) { const cs = SPL.cshadows[i]; cs.visible = r.root.visible && !calm; cs.position.set(x + Math.sin(r.root.rotation.y) * .25, y + .045, z + Math.cos(r.root.rotation.y) * .25); cs.rotation.y = r.root.rotation.y; cs.scale.setScalar(cl && i === 0 ? 1.15 : .95); }
    spl2w(x, y + .25, z, _splW); SPL.U.uSled.value[i].set(x, y + .25, z);
  });
  if (!SPL.hit && SPL.in > 3.9) { SPL.hit = true; posterFlash(); }
  const B = SPL.in > 3.9 ? Math.exp(-(SPL.in - 3.9) * 2.8) : 0; SPL.U.uB.value = B;
  updateScroll(rdt);
  if (SPL.avU) SPL.avU.value = SPL.t;
  if (SPL.bgm) SPL.bgm.position.x = -SPL.px * 9;
  if (SPL.swirl) SPL.swirl.rotation.y = SPL.t * .05;
  if (SPL.bulbs) SPL.bulbs.material.opacity = .85 + .15 * Math.sin(SPL.t * 2.2);
  if (SPL.treeLights) for (const tl of SPL.treeLights) tl.material.opacity = .8 + .2 * Math.sin(SPL.t * 2.4 + tl.userData.ph) * Math.sin(SPL.t * .9 + tl.userData.ph * 1.7);
  if (SPL.glit) for (const gp of SPL.glit) gp.material.opacity = .12 + .88 * Math.max(0, Math.sin(SPL.t * 2.6 + gp.userData.ph)) ** 2;
  if (SPL.star) SPL.star.material.opacity = .8 + .2 * Math.sin(SPL.t * 3.1);
  SPL.U.uFlow.value = (SV().flow || 1) * (1 + (SPL.leaving ? 3.2 * Math.min(1, SPL.leaveT / 1.25) : 0));
  SPL.U.uT.value = SPL.t; SPL.dome.material.uniforms.uT.value = SPL.t; SPL.sea.material.uniforms.uT.value = SPL.t;
  // the camera: low, looking up at them, slowly drifting; the pointer moves it a little
  let C = SV().cam, r = portrait ? C.rP : wide ? C.r : C.rT, lift = (1 - e) * (CL0 ? -.5 : 3.2), cxl = (calm ? 0 : SPL.px * .6) + Math.sin(SPL.t * .13) * .35, cyl = C.cy - lift + (calm ? 0 : -SPL.py * .5) + Math.sin(SPL.t * .17) * .25, czl = -(r + (1 - e) * (CL0 ? -3.6 : 7) + Math.sin(SPL.t * .1) * (CL0 ? .15 : .5));
  let lookZ = 2.6, lookY = null;
  if (CL0 && SPL.tY) {   // tracking shot: starts up the hill in front of the riders, backs down the slope with them, and settles with a long ease
    const camZ = -r + (1 - e) * 100; czl = camZ;
    cyl = SPL.tY(0, camZ) + (C.cy - SPL.tY(0, -r)) - lift + (1 - e) * 9 + (calm ? 0 : -SPL.py * .4) + Math.sin(SPL.t * .17) * .12;   // a little crane up front keeps it clear of the hills
    const LK = SPL.leaving ? 1 - Math.pow(1 - Math.min(1, SPL.leaveT / 1.25), 3) : 0; czl += LK * 1.5; cyl -= LK * .25; lookZ = camZ + LK * 1.5 + r + 2.6; lookY = SPL.tY(0, lookZ) + ((portrait ? C.lyP : C.ly) - SPL.tY(0, 2.6));
  }
  camera.position.set(SPL.c.x - cxl, SPL.c.y + cyl, SPL.c.z - czl);
  const lx = (portrait ? 0 : wide ? .8 : .3), ly = portrait ? C.lyP : C.ly;
  camera.lookAt(SPL.c.x - lx, SPL.c.y + (lookY !== null ? lookY : ly), SPL.c.z - lookZ); camera.rotateZ(calm ? 0 : -C.roll + Math.sin(SPL.t * .45) * .035); if (!calm) { camera.position.x += (Math.sin(SPL.t * 5.3) + Math.sin(SPL.t * 8.1)) * (.03 * C.shake + B * .12); camera.position.y += (Math.sin(SPL.t * 6.1 + 1) + Math.sin(SPL.t * 9.3)) * .03 * C.shake; }
  const fov = (portrait ? C.fovP : C.fov) + (calm ? 0 : B * 9 + (SV().cliff ? Math.sin(SPL.t * 1.1) * 1.6 : 0)); if (Math.abs(camera.fov - fov) > .01) { camera.fov = fov; camera.updateProjectionMatrix(); updateScale(); }
  SPL.U.uK.value = (renderer.domElement.height || innerHeight) / (2 * Math.tan(camera.fov * Math.PI / 360));
}
async function loadSled() {
  if (window.HEROES) { await switchHero(heroSaved()); dressThieves(); if (HERO.on) return; }
  if (!window.SLED_GLB) return;
  try {
    const raw = atob(window.SLED_GLB), buf = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
    const gltf = await new GLTFLoader().parseAsync(buf.buffer, '');
    let src = null; gltf.scene.traverse(o => { if (o.isMesh && !src) src = o; });
    if (!src) return;
    src.geometry.computeVertexNormals();
    const map = src.material.map; if (map) { map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = renderer.capabilities.getMaxAnisotropy(); }
    const mat = new THREE.MeshStandardMaterial({ map, roughness: .72, metalness: 0, side: THREE.DoubleSide, color: new THREE.Color().setRGB(1.08, 1.0, .95) });
    mat.onBeforeCompile = vcLegacy;                                      // same cool moonlit rim as everything else
    if (GFX) GFX.patchProp(mat, { s1: '3.0', s2: '11.0', fuzz: '.12', weave: '.5', snow: 'uSnowK*.8', rime: true, ds: true });
    const m = new THREE.Mesh(src.geometry, mat); m.castShadow = m.receiveShadow = true;
    m.scale.setScalar(SLED.len); if (SLED.flip) m.rotation.y = Math.PI;
    pInner.add(m); pSledProc.visible = false; SLED.mesh = m;
    kid.root.position.y = SLED.seat;
  } catch (e) { console.warn('[sled] model failed, keeping the hand-built sled', e); }
}
const pBlob = new THREE.Mesh(blobGeo, blobMat); pBlob.scale.set(1.3, 1, 2.2); scene.add(pBlob);
setShadow(player);

/* ================================================================
   Pools: runners, pins, pickups, crates, snowballs
================================================================ */
const THIEF_STYLES = [
  { coat: 0x4a3a30, coat2: 0x3a2d25, hat: 0x1d1c22, pants: 0x34302c, mitt: 0x222222 },
  { coat: 0x2e3a52, coat2: 0x253046, hat: 0x7a2a26, hat2: 0x5e1f1c, pants: 0x2a2a30, mitt: 0x3a2a1a },
  { coat: 0x5a3b2c, coat2: 0x4a2f23, hat: 0x2c3b2c, pants: 0x403a33, mitt: 0x222222 },
];
const runners = THIEF_STYLES.map((st, i) => {
  const root = new THREE.Group(), inner = new THREE.Group(); root.add(inner); scene.add(root);
  inner.add(makeSled({ len: 1.9, wid: .78, runner: 0x2a2d33, wood: 0x7d5532, slats: 6 }));
  const person = makePerson({ model: 'thief' + i, pose: 'sit', w: 1.18, face: true, sack: true, ...st, scale: 1.08 });
  person.root.position.set(0, .36, .08); inner.add(person.root);
  const blob = new THREE.Mesh(blobGeo, blobMat); blob.scale.set(1.6, 1, 2.6); scene.add(blob);
  root.visible = blob.visible = false; setShadow(root);
  const hat = new THREE.Mesh(person_(`thief${i}_hat`) || merge([P_(new THREE.SphereGeometry(.24, 14, 9, 0, Math.PI * 2, 0, Math.PI / 2), st.hat), P_(new THREE.CylinderGeometry(.25, .25, .1, 14), st.hat2 || st.hat, 0, .03, 0)]), vcMat);
  hat.visible = false; hat.castShadow = true; scene.add(hat);
  return { id: i, root, inner, person, blob, hat, stars: makeStars(), active: false, state: 'off', trail: new Trail([-.39, .39], .065, 90) };
});
const pins = [];
const pinPool = Array.from({ length: 7 }, (_, i) => {
  const st = THIEF_STYLES[i % 3];
  const p = makePerson({ model: 'thief' + (i % 3), pose: 'stand', w: 1.2, face: true, ...st, scale: 1.15 });
  const g = new THREE.Group(); g.add(p.root); p.root.position.y = .98; scene.add(g); g.visible = false;
  const blob = new THREE.Mesh(blobGeo, blobMat); blob.scale.set(1.2, 1, 1.2); scene.add(blob); blob.visible = false; setShadow(g);
  return { g, p, blob, used: false };
});
function spawnPin(u, z) {
  const it = pinPool.find(p => !p.used); if (!it) return;
  it.used = true; it.g.visible = it.blob.visible = true;
  it.p.root.rotation.set(0, 0, 0); it.p.body.rotation.set(0, 0, 0);
  pins.push({ it, u, z, h: 0, state: 'stand', t: rand(0, 6), vz: 0, vl: 0, vh: 0, spin: 0, fall: 0 });
}
function freePin(pn) { pn.it.used = false; pn.it.g.visible = pn.it.blob.visible = false; }

const pickups = [];
const PK = {
  ammo: () => new THREE.Mesh(merge([
    P_(new THREE.CylinderGeometry(.42, .34, .42, 12), 0x8a5a2e, 0, .21, 0), P_(new THREE.TorusGeometry(.42, .04, 6, 16), 0x5a3a1e, 0, .42, 0, Math.PI / 2),
    ...[[0, .5, 0], [.18, .48, .12], [-.17, .47, .1], [.05, .48, -.18], [-.1, .66, -.02], [.12, .64, .02]].map(([x, y, z]) => P_(new THREE.SphereGeometry(.15, 10, 8), 0xf6f8ff, x, y, z))]), vcMat),
  heart: () => new THREE.Mesh(merge([
    P_(new THREE.CylinderGeometry(.26, .22, .5, 14), 0xc8342b, 0, .25, 0), P_(new THREE.TorusGeometry(.13, .04, 6, 10), 0xc8342b, .28, .27, 0, 0, 0, 0),
    P_(new THREE.CylinderGeometry(.24, .24, .03, 14), 0x5a2e18, 0, .48, 0), P_(new THREE.SphereGeometry(.13, 8, 6), 0xffffff, -.05, .53, .03), P_(new THREE.SphereGeometry(.1, 8, 6), 0xffffff, .08, .55, -.04),
    P_(new THREE.BoxGeometry(.2, .2, .04), 0xffffff, 0, .25, .24)]), vcMat),
  gift: () => new THREE.Mesh(merge([
    P_(new THREE.BoxGeometry(.6, .5, .6), 0x2f7d4a, 0, .25, 0), P_(new THREE.BoxGeometry(.64, .52, .1), 0xe4b54a, 0, .25, 0), P_(new THREE.BoxGeometry(.1, .52, .64), 0xe4b54a, 0, .25, 0),
    P_(new THREE.TorusGeometry(.1, .035, 6, 10), 0xe4b54a, -.08, .56, 0, 0, 0, .6), P_(new THREE.TorusGeometry(.1, .035, 6, 10), 0xe4b54a, .08, .56, 0, 0, 0, -.6)]), vcMat),
};
PK.rocket = () => new THREE.Mesh(merge([
  P_(new THREE.CylinderGeometry(.2, .2, .8, 14), 0xd23b2b, 0, .55, 0), P_(new THREE.ConeGeometry(.2, .36, 14), 0xf2f2f2, 0, 1.13, 0),
  P_(new THREE.CylinderGeometry(.21, .21, .08, 14), 0xf2c14a, 0, .78, 0), P_(new THREE.CylinderGeometry(.12, .16, .14, 12), 0x333333, 0, .1, 0),
  ...[0, 1, 2].map(i => P_(new THREE.BoxGeometry(.04, .3, .26), 0xf2c14a, Math.sin(i * 2.09) * .2, .3, Math.cos(i * 2.09) * .2, 0, i * 2.09, 0))]), vcMat);
PK.magnet = () => new THREE.Mesh(merge([
  P_(new THREE.TorusGeometry(.32, .11, 10, 20, Math.PI), 0xd23b2b, 0, .62, 0),
  P_(new THREE.CylinderGeometry(.11, .11, .3, 12), 0xd23b2b, -.32, .47, 0), P_(new THREE.CylinderGeometry(.11, .11, .3, 12), 0xd23b2b, .32, .47, 0),
  P_(new THREE.CylinderGeometry(.115, .115, .16, 12), 0xe8eef5, -.32, .25, 0), P_(new THREE.CylinderGeometry(.115, .115, .16, 12), 0xe8eef5, .32, .25, 0)]), vcMat);
for (const k of ['ammo', 'heart', 'gift', 'rocket', 'magnet']) { const g = PROP(k); if (g) PK[k] = () => new THREE.Mesh(g, vcMat); }
const pickupPool = { ammo: [], heart: [], gift: [], rocket: [], magnet: [] };
const PK_COL = { heart: 0xff6a5a, gift: 0xffd27a, ammo: 0xbfd4ff, rocket: 0xffa040, magnet: 0x8ec8ff };
for (const k in pickupPool) for (let i = 0; i < (k === 'gift' ? 16 : 8); i++) {   // 16 gifts: chunks pre-place pickups far ahead, KO gifts must still find a free one
  const m = PK[k](); const g = new THREE.Group(); g.add(m);
  const gl = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: PK_COL[k], blending: THREE.AdditiveBlending, depthWrite: false, opacity: k === 'gift' ? .28 : k === 'rocket' || k === 'magnet' ? .6 : .45 }));
  gl.scale.setScalar(k === 'gift' ? 1.5 : k === 'rocket' || k === 'magnet' ? 2.4 : 1.9); gl.position.y = .35; g.add(gl);
  g.visible = false; scene.add(g); setShadow(g, true, false); pickupPool[k].push({ g, m, used: false });
}
function spawnPickup(type, u, z, h = 0, vz = 0, vh = 0) {
  const it = pickupPool[type].find(p => !p.used); if (!it) return;
  it.used = true; it.g.visible = true;
  pickups.push({ it, type, u, z, h, vz, vh, t: rand(0, 6) });
}

const crates = [];
const crateProto = merge([P_(new THREE.CylinderGeometry(.3, .27, .5, 12), 0x9aa3ad, 0, .25, 0), P_(new THREE.CylinderGeometry(.31, .31, .05, 12), 0xc33a2e, 0, .5, 0),
  P_(new THREE.TorusGeometry(.22, .015, 4, 12, Math.PI), 0x333333, 0, .5, 0, 0, Math.PI / 2), P_(new THREE.BoxGeometry(.25, .3, .02), 0xe6dccb, 0, .27, .29)]);
const cratePool = Array.from({ length: 8 }, () => { const m = new THREE.Mesh(crateProto, vcMat); m.visible = false; m.castShadow = true; scene.add(m); return { m, used: false }; });

// small gifts to collect: one instanced draw call
const COINN = 240, coins = [];
const coinMesh = new THREE.InstancedMesh(PROP('coin') || merge([
  P_(new THREE.BoxGeometry(.42, .36, .42), 0x2f8d52, 0, 0, 0), P_(new THREE.BoxGeometry(.45, .38, .09), 0xf0c050, 0, 0, 0), P_(new THREE.BoxGeometry(.09, .38, .45), 0xf0c050, 0, 0, 0),
  P_(new THREE.SphereGeometry(.09, 6, 5), 0xf0c050, 0, .22, 0)]),
  new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .45, emissive: 0xffa030, emissiveIntensity: .22 }), COINN);
coinMesh.frustumCulled = false; coinMesh.count = 0; scene.add(coinMesh);
// where a loose pickup may lie so that a good rider can take it AND the gifts around it. null: nowhere, leave it out.
function reachableU(z, u) {
  if (!CTRL.lanes) return u;
  const near = [...coins, ...pickups].filter(c => Math.abs(c.z - z) < 4.5);
  if (!near.length) return u;
  const to = near.reduce((a, c) => Math.abs(c.z - z) < Math.abs(a.z - z) ? c : a).u;   // the lane of the closest one
  return near.every(c => Math.abs(c.u - to) < 2) ? to : null;
}
function spawnCoin(u, z, h = 0) { if (coins.length < COINN) coins.push({ u, z, h, ph: z * .37 }); }
const megas = [];
const megaPool = [0, 1].map(() => { const m = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), sbMat); m.visible = false; m.castShadow = true; scene.add(m); return { m, used: false }; });
const aura = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(3.2, 1.7, .5), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .4 }));
aura.position.set(0, .25, 1.3); aura.visible = false; player.add(aura);
const snowballs = [];
const sbGeo = new THREE.SphereGeometry(.15, 12, 10);
const sbPool = Array.from({ length: 32 }, () => {
  const m = new THREE.Mesh(sbGeo, sbMat); m.visible = false; scene.add(m);
  const tr = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xcfe0ff, blending: THREE.AdditiveBlending, depthWrite: false, opacity: .45 })); tr.scale.setScalar(.8); m.add(tr);
  return { m, used: false };
});
const debris = [];

/* ================================================================
   Particles (spray, puffs) + snowfall
================================================================ */
const ptUniforms = { uTex: { value: dotTex }, uScale: { value: 600 } };
class Particles {
  constructor(n, additive = false) {
    this.grav = 7; this.dragK = 2.2;
    this.n = n; this.i = 0;
    this.pos = new Float32Array(n * 3); this.vel = new Float32Array(n * 3);
    this.life = new Float32Array(n); this.max = new Float32Array(n).fill(1);
    this.size = new Float32Array(n); this.alpha = new Float32Array(n); this.sz0 = new Float32Array(n); this.col = new Float32Array(n * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    g.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3));
    this.geo = g;
    this.pts = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: ptUniforms, transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: `attribute float aSize; attribute float aAlpha; attribute vec3 aColor; uniform float uScale; varying float vA; varying vec3 vC;
        void main(){ vec4 mv=modelViewMatrix*vec4(position,1.); gl_Position=projectionMatrix*mv; gl_PointSize=aSize*uScale/max(.1,-mv.z); vA=aAlpha; vC=aColor; }`,
      fragmentShader: `uniform sampler2D uTex; varying float vA; varying vec3 vC; void main(){ float a=texture2D(uTex,gl_PointCoord).a*vA; if(a<.01) discard; gl_FragColor=vec4(vC,a); }`
    }));
    this.pts.frustumCulled = false; scene.add(this.pts);
  }
  emit(x, y, z, vx, vy, vz, life, size, alpha = .9, r = .93, g = .95, b = 1) {
    if (this.gpu && GFX && GFX.on) { GFX.parts.legacy(x, y, z, vx, vy, vz, life, size, alpha, r, g, b); return; }
    const i = this.i; this.i = (this.i + 1) % this.n;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.life[i] = this.max[i] = life; this.sz0[i] = size; this.alpha[i] = alpha;
    this.col[i * 3] = r; this.col[i * 3 + 1] = g; this.col[i * 3 + 2] = b;
  }
  burst(p, n, spd, life, size, up = 2, col) {
    for (let k = 0; k < n; k++) this.emit(p.x, p.y, p.z, rand(-spd, spd), rand(0, spd) + up, rand(-spd, spd), life * rand(.6, 1.2), size * rand(.6, 1.3), .95, ...(col || [.93, .95, 1]));
  }
  update(dt) {
    if (this.gpu && GFX && GFX.on) { if (this.pts.visible) { this.pts.visible = false; this.life.fill(0); } return; }
    this.pts.visible = true;
    const drag = Math.exp(-this.dragK * dt);
    for (let i = 0; i < this.n; i++) {
      if (this.life[i] <= 0) { this.size[i] = 0; continue; }
      this.life[i] -= dt;
      const t = this.life[i] / this.max[i];
      this.vel[i * 3 + 1] -= this.grav * dt;
      this.vel[i * 3] *= drag; this.vel[i * 3 + 1] *= drag; this.vel[i * 3 + 2] *= drag;
      this.pos[i * 3] += this.vel[i * 3] * dt; this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt; this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.size[i] = this.sz0[i] * (1.6 - t * .6);
      this.alpha[i] = Math.min(1, t * 1.6) * .85;
    }
    this.geo.attributes.position.needsUpdate = this.geo.attributes.aSize.needsUpdate = this.geo.attributes.aAlpha.needsUpdate = this.geo.attributes.aColor.needsUpdate = true;
  }
}
const fx = new Particles(isTouch ? 500 : 800); fx.gpu = true;
const fw = new Particles(isTouch ? 900 : 1600, true); fw.grav = 4.5; fw.dragK = 1.1;
const rockets = []; let fwT = 2.5;
const FW_COLS = [[3.2, .55, .4], [3.2, 2.3, .6], [.6, 2.8, 1.2], [.8, 1.5, 3.4], [3, .8, 2.8], [3, 3, 3], [3.2, 1.4, .3]];
function updateFireworks(dt) {
  fwT -= dt;
  const rate = LV.id === 'tirol' ? (vfac(P.z - 150) > .3 ? .9 : 2.8) : 2.4;
  const volley = state === 'play' && G.fwVolley > 0;
  if (fwT <= 0 && !(state === 'title' && SPL.ok) && state !== 'over' && (state !== 'play' || volley)) {   // in a run: fireworks only at milestones
    fwT = volley ? (G.fwVolley--, rand(.3, .5)) : rate * rand(.6, 1.4);
    const side = Math.random() < .5 ? -1 : 1, z = P.z - rand(105, 185), u = side * rand(26, 85), b = state === 'title' && SPL.ok ? new THREE.Vector3(SPL.c.x + rand(-45, 45), SPL.c.y + 2, SPL.c.z - rand(55, 95)) : wpos(u, z, 0);
    if (state === 'title' && SPL.ok) fwT = rand(1.2, 2.6);
    rockets.push({ x: b.x, y: b.y, z: b.z, vx: rand(-2, 2), vh: rand(36, 46), col: FW_COLS[(Math.random() * FW_COLS.length) | 0], col2: FW_COLS[(Math.random() * FW_COLS.length) | 0] });
    sfx('whistle');
  }
  for (let i = rockets.length - 1; i >= 0; i--) {
    const r = rockets[i]; r.vh -= 14 * dt; r.y += r.vh * dt; r.x += r.vx * dt;
    if (Math.random() < .8) fw.emit(r.x, r.y, r.z, rand(-.5, .5), rand(-2, 0), rand(-.5, .5), .5, .6, .8, 2.6, 1.6, .7);
    if (r.vh < 5) {
      const n = isTouch ? 70 : 110, sp = rand(13, 19), ring = Math.random() < .35;
      for (let k = 0; k < n; k++) {
        let vx, vy, vz;
        if (ring) { const a = k / n * Math.PI * 2; vx = Math.cos(a); vy = Math.sin(a); vz = rand(-.15, .15); }
        else { const u = rand(-1, 1), a = rand(0, Math.PI * 2), q = Math.sqrt(1 - u * u); vx = q * Math.cos(a); vy = u; vz = q * Math.sin(a); }
        const c = k % 3 ? r.col : r.col2, s = sp * rand(.85, 1.05);
        fw.emit(r.x, r.y, r.z, vx * s, vy * s, vz * s, rand(1.4, 2.3), rand(1.3, 2.0), 1, c[0], c[1], c[2]);
      }
      sfx('boom', Math.hypot(r.x - camera.position.x, r.z - camera.position.z));
      rockets.splice(i, 1);
    }
  }
  fw.update(dt);
}

const SNOW_BASE = isTouch ? 1400 : 2400, SNOWN = window.SNOWFX ? Math.round(SNOW_BASE * 2.4) : SNOW_BASE;   // SNOW_BASE is what the old renderer draws
const snowGeo = new THREE.BufferGeometry();
{
  const p = new Float32Array(SNOWN * 3), r = new Float32Array(SNOWN);
  for (let i = 0; i < SNOWN; i++) { p[i * 3] = Math.random() * 64; p[i * 3 + 1] = Math.random() * 38; p[i * 3 + 2] = Math.random() * 96; r[i] = Math.random(); }
  snowGeo.setAttribute('position', new THREE.BufferAttribute(p, 3));
  snowGeo.setAttribute('aR', new THREE.BufferAttribute(r, 1)); snowGeo.setDrawRange(0, SNOW_BASE);
}
const _rd = new THREE.Vector3(), _nearBox = new THREE.Vector3(7, 4.6, 7);
const snowU = { uRush: { value: new THREE.Vector3() }, uRushN: { value: new THREE.Vector3() }, uSpd: { value: 0 }, uFocus: { value: 7.5 }, uMaxPt: { value: Math.min(320, renderer.capabilities.maxPointSize || 64) }, uTime: { value: 0 }, uCam: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(64, 38, 96) }, uScale: ptUniforms.uScale, uTex: { value: dotTex },
  uLamps: { value: Array.from({ length: 5 }, () => new THREE.Vector3(0, -1e4, 0)) } };
const snowfall = new THREE.Points(snowGeo, new THREE.ShaderMaterial({
  uniforms: snowU, transparent: true, depthWrite: false,
  vertexShader: `uniform float uTime,uScale,uFocus,uMaxPt,uSpd; uniform vec3 uRush,uRushN; uniform vec3 uCam,uBox; uniform vec3 uLamps[5]; attribute float aR; varying float vA; varying float vW; varying float vU; varying vec2 vRot; varying float vFro; varying float vStr;
    void main(){
      vec3 drift=vec3(sin(uTime*.6+aR*40.)*.9, -uTime*(1.5+aR*1.6), cos(uTime*.45+aR*25.)*.7);
      // 15 % of the flakes live in a small box right in front of the lens: the big soft discs drifting past
      bool nearL=aR<.15; vec3 bx=nearL?vec3(7.,4.6,7.):uBox;
      vec3 o=uCam-bx*.5+vec3(0.,nearL?.4:0.,-bx.z*(nearL?.55:.28));
      vec3 p=o+mod(position*(nearL?bx/uBox:vec3(1.))+drift*(nearL?.7:1.)+(nearL?uRushN:uRush)-o,bx);   // + headwind rushing at the lens
      vec4 mv=modelViewMatrix*vec4(p,1.); gl_Position=projectionMatrix*mv;
      float d=-mv.z;
      // lens model: sharp around the focus distance, soft discs near the lens
      float diam=(.04+aR*.065)*uScale/max(d,.1);
      float coc=abs(1./max(d,.25)-1./uFocus)*.09*uScale*(d<uFocus?1.:.4);
      float size=max(1.6,diam+coc*1.6);
      vU=coc*1.6/size;
      float lys=clamp(pow((diam+1.2)/size,.8),.14,1.);
      gl_PointSize=min(size,uMaxPt);
      vRot=vec2(cos(aR*31.+uTime*(.8+aR)),sin(aR*31.+uTime*(.8+aR)));
      vFro=fract(aR*7.31); vStr=1.+fract(aR*13.7)*.22;
      // speed streaks: stretch flakes outward from the centre of the screen, the big near ones most
      vec2 ndc=gl_Position.xy/gl_Position.w; float rl=length(ndc);
      float st=1.+uSpd*clamp(size/30.,.25,1.6)*(.35+rl)*1.9;
      if(st>1.06){ float ph=atan(ndc.y,ndc.x); vRot=vec2(-sin(ph),cos(ph)); vStr=max(vStr,st); gl_PointSize=min(gl_PointSize*sqrt(st),uMaxPt); }
      // blurry foreground flakes never cover the middle of the path within 30 m (you must see what's coming)
      float corridor=(1.-smoothstep(.22,.42,abs(ndc.x)))*(1.-smoothstep(.15,.35,ndc.y))*smoothstep(-1.,-.85,ndc.y);
      vA=smoothstep(.35,1.1,d)*(1.-smoothstep(38.,62.,d))*(nearL?.6:(.55+aR*.45))*lys*(.72+.28*sin(uTime*3.1+aR*90.));
      vA*=1.-corridor*smoothstep(.15,.4,vU)*(1.-smoothstep(26.,32.,d));
      float w=0.; for(int i=0;i<5;i++){ vec3 q=p-uLamps[i]; q.y*=.55; w+=exp(-dot(q,q)/10.); }
      vW=min(w,1.); vA=min(1.,vA*(1.+vW*1.2));
    }`,
  fragmentShader: `varying float vA; varying float vW; varying float vU; varying vec2 vRot; varying float vFro; varying float vStr;
    void main(){
      vec2 p=gl_PointCoord*2.-1.;
      p=vec2(vRot.x*p.x-vRot.y*p.y, vRot.y*p.x+vRot.x*p.y); p.x*=vStr;
      float r=length(p); if(r>1.) discard;
      float th=atan(p.y,p.x);
      float uj=(.2*sin(3.*th+vFro*6.283)+.12*sin(5.*th+vFro*17.)+.07*sin(8.*th+vFro*31.))*(1.-vU);
      float rr=r/(1.+uj);
      float kj=mix(.5,.05,vU), br=mix(.16,.5,vU), dd=max(rr-kj,0.)/br;
      float a=exp(-dd*dd)+exp(-rr*rr*22.)*.45*(1.-vU);
      a*=1.-smoothstep(.86,1.,r);
      a=min(a,1.)*vA; if(a<.004) discard;
      gl_FragColor=vec4(mix(vec3(.86,.9,1.),vec3(2.6,1.7,.85),vW),a*.9);
    }`
}));
snowfall.frustumCulled = false; scene.add(snowfall);

/* ================================================================
   Audio (all procedural, original)
================================================================ */
const AU = { ctx: null, muted: store.get('sj_muted2', true) };
const SOUND_ENABLED = false; // all audio disabled
function auInit() {
  if (!SOUND_ENABLED) return;
  if (AU.ctx) { AU.ctx.resume(); return; }
  const Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return;
  const c = AU.ctx = new Ctx();
  AU.master = c.createGain(); AU.master.gain.value = AU.muted ? 0 : .85;
  const comp = c.createDynamicsCompressor(); AU.master.connect(comp); comp.connect(c.destination);
  AU.sfx = c.createGain(); AU.sfx.gain.value = .9; AU.sfx.connect(AU.master);
  AU.mus = c.createGain(); AU.mus.gain.value = .32; AU.mus.connect(AU.master);
  const len = c.sampleRate * 2.4, ir = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2); }
  AU.rev = c.createConvolver(); AU.rev.buffer = ir; const rg = c.createGain(); rg.gain.value = .42; AU.rev.connect(rg); rg.connect(AU.master);
  const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), nd = nb.getChannelData(0); for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  AU.noise = nb;
  const mk = (type, f, q) => { const s = c.createBufferSource(); s.buffer = nb; s.loop = true; const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q; const g = c.createGain(); g.gain.value = 0; s.connect(fl); fl.connect(g); g.connect(AU.master); s.start(); return { fl, g }; };
  AU.wind = mk('bandpass', 500, .6); AU.hiss = mk('highpass', 2800, .5);
  AU.step = 0; AU.next = c.currentTime + .15;
  setInterval(musicTick, 60);
}
function env(g, t, a, peak, d) { g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(.0001, t + a + d); }
function tone(f, t, o = {}) {
  const c = AU.ctx, os = c.createOscillator(), g = c.createGain();
  os.type = o.type || 'sine'; os.frequency.setValueAtTime(f, t);
  if (o.to) os.frequency.exponentialRampToValueAtTime(o.to, t + (o.st || .1));
  env(g, t, o.a || .004, o.p || .2, o.d || .4); os.connect(g); g.connect(o.dest || AU.sfx);
  if (o.rev) { const s = c.createGain(); s.gain.value = o.rev; g.connect(s); s.connect(AU.rev); }
  os.start(t); os.stop(t + (o.a || .004) + (o.d || .4) + .05);
}
function noise(t, o = {}) {
  const c = AU.ctx, s = c.createBufferSource(), fl = c.createBiquadFilter(), g = c.createGain();
  s.buffer = AU.noise; fl.type = o.type || 'bandpass'; fl.frequency.setValueAtTime(o.f || 1000, t); fl.Q.value = o.q || 1;
  if (o.f2) fl.frequency.exponentialRampToValueAtTime(o.f2, t + (o.d || .2));
  env(g, t, o.a || .005, o.p || .3, o.d || .2); s.connect(fl); fl.connect(g); g.connect(o.dest || AU.sfx);
  if (o.rev) { const r = c.createGain(); r.gain.value = o.rev; g.connect(r); r.connect(AU.rev); }
  s.start(t, Math.random() * 1.5, (o.d || .2) + .1);
}
const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
function celesta(m, t, v = .5, dest) {
  const f = mtof(m), d = dest || AU.mus;
  tone(f, t, { p: .16 * v, d: 1.3, dest: d, rev: .5 }); tone(f * 2, t, { p: .05 * v, d: .5, dest: d, rev: .3 }); tone(f * 4.01, t, { p: .018 * v, d: .18, dest: d });
}
function jingle(t, v = 1) {
  for (let k = 0; k < 4; k++) tone(rand(3200, 6200), t + k * .011, { p: .022 * v, d: .1 });
  noise(t, { type: 'highpass', f: 7000, p: .05 * v, d: .07 });
}
// original score: cosy waltz on the title, a sneaky minor-key chase while playing
const CHORDS = [[62, 66, 69], [59, 62, 66], [55, 59, 62], [57, 61, 64], [62, 66, 69], [54, 57, 61], [52, 55, 59], [57, 61, 64]];
const MEL = [81, 78, 79, 76, 81, 81, 79, 76];
const CHASE = [[62, 65, 69], [58, 62, 65], [55, 58, 62], [57, 61, 64], [62, 65, 69], [58, 62, 65], [55, 58, 62], [57, 61, 67]];
const CHASE_MEL = [[74, 0, 77, 76, 74, 73], [74, 0, 70, 0, 74, 77], [79, 0, 77, 74, 70, 74], [73, 0, 76, 0, 79, 76], [74, 0, 77, 76, 74, 73], [74, 0, 70, 74, 77, 82], [81, 79, 77, 74, 70, 67], [69, 0, 73, 76, 79, 0]];
const ARP = [0, 1, 2, 3, 2, 1];
function pad(ch, t, dur, v = 1) {
  const c = AU.ctx;
  for (const m of ch) for (const det of [-7, 7]) {
    const o = c.createOscillator(), fl = c.createBiquadFilter(), g = c.createGain();
    o.type = 'sawtooth'; o.frequency.value = mtof(m); o.detune.value = det;
    fl.type = 'lowpass'; fl.frequency.value = 950; fl.Q.value = .4;
    g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(.016 * v, t + .45); g.gain.setValueAtTime(.016 * v, t + dur - .2); g.gain.linearRampToValueAtTime(.0001, t + dur + .5);
    o.connect(fl); fl.connect(g); g.connect(AU.mus); const r = c.createGain(); r.gain.value = .6; g.connect(r); r.connect(AU.rev);
    o.start(t); o.stop(t + dur + .6);
  }
}
function musicTick() {
  const c = AU.ctx; if (!c) return;
  while (AU.next < c.currentTime + .3) {
    const chase = state === 'play' || state === 'paused';
    const eighth = chase ? 60 / 168 / 2 : 60 / 138 / 2;
    const s = AU.step, bar = Math.floor(s / 6) % 8, i = s % 6, t = AU.next;
    if (chase) {
      const ch = CHASE[bar], m = CHASE_MEL[bar][i];
      if (i === 0) { pad(ch.map(n => n), t, eighth * 6, .9); tone(mtof(ch[0] - 24), t, { type: 'triangle', p: .2, d: .25, dest: AU.mus }); jingle(t, 1.3); }
      if (i === 2 || i === 4) tone(mtof(ch[i === 2 ? 2 : 1] - 12), t, { type: 'triangle', p: .1, d: .14, dest: AU.mus });
      if (m) { const f = mtof(m + 12); tone(f, t, { p: .085, d: .32, dest: AU.mus, rev: .35 }); tone(f * 2, t, { p: .02, d: .12, dest: AU.mus }); }
      if (i === 3 || i === 5) jingle(t, .55);
    } else {
      const ch = CHORDS[bar], n = ARP[i] === 3 ? ch[0] + 24 : ch[ARP[i]] + 12;
      celesta(n, t, i === 0 ? .75 : .5);
      if (i === 0) { pad(ch, t, eighth * 6, .8); tone(mtof(ch[0] - 12), t, { type: 'triangle', p: .14, d: .9, dest: AU.mus }); if (Math.floor(s / 48) % 2) celesta(MEL[bar] + 12, t, .55); }
      if (i === 2 || i === 4) tone(mtof(ch[2] - 12), t, { type: 'triangle', p: .06, d: .35, dest: AU.mus });
    }
    AU.next += eighth; AU.step++;
  }
}
function voice(t, f0, f1, dur, q = 3, fc = 1100, p = .18, vib = 7) {
  const c = AU.ctx, o = c.createOscillator(), fl = c.createBiquadFilter(), g = c.createGain(), l = c.createOscillator(), lg = c.createGain();
  o.type = 'sawtooth'; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  l.frequency.value = vib; lg.gain.value = f0 * .05; l.connect(lg); lg.connect(o.frequency);
  fl.type = 'bandpass'; fl.Q.value = q; fl.frequency.setValueAtTime(fc, t); fl.frequency.exponentialRampToValueAtTime(fc * .6, t + dur);
  env(g, t, .03, p, dur); o.connect(fl); fl.connect(g); g.connect(AU.sfx);
  o.start(t); l.start(t); o.stop(t + dur + .1); l.stop(t + dur + .1);
}
const SFX = {
  whistle() { const t = AU.ctx.currentTime; tone(rand(700, 900), t, { to: rand(1900, 2500), st: 1.1, p: .018, d: 1.1 }); },
  boom(dist = 150) { const t = AU.ctx.currentTime + Math.min(.6, dist / 340); const v = clamp(90 / dist, .25, 1);
    noise(t, { type: 'lowpass', f: 260, p: .55 * v, d: .9, rev: .5 }); tone(60, t, { to: 32, st: .5, p: .35 * v, d: .6 });
    for (let k = 0; k < 9; k++) noise(t + .25 + Math.random() * .7, { type: 'highpass', f: 4000, p: .05 * v, d: .03 }); },
  yelp() { const t = AU.ctx.currentTime; voice(t, rand(560, 680), rand(170, 230), .75); },
  oof() { const t = AU.ctx.currentTime; voice(t, rand(220, 260), 130, .2, 2, 700, .16, 0); },
  flump() { const t = AU.ctx.currentTime; noise(t, { type: 'lowpass', f: 420, p: .8, d: .38 }); tone(85, t, { to: 38, st: .25, p: .5, d: .3 }); },
  crack() { const t = AU.ctx.currentTime; for (let k = 0; k < 4; k++) noise(t + k * .025, { type: 'highpass', f: 2500, p: .3, d: .03 }); tone(150, t, { type: 'square', to: 90, st: .08, p: .08, d: .1 }); },
  avalanche() { const t = AU.ctx.currentTime; noise(t, { type: 'lowpass', f: 300, f2: 1100, p: .9, d: .9, rev: .35 }); tone(70, t, { to: 35, st: .5, p: .5, d: .6 }); },
  slip() { const t = AU.ctx.currentTime; tone(380, t, { type: 'triangle', to: 1300, st: .35, p: .12, d: .4 }); noise(t, { type: 'highpass', f: 5000, p: .1, d: .4 }); },
  throw() { const t = AU.ctx.currentTime; noise(t, { f: 500, f2: 2600, p: .22, d: .16, q: 1.4 }); },
  hit() { const t = AU.ctx.currentTime; noise(t, { type: 'lowpass', f: 1400, p: .55, d: .13 }); tone(170, t, { to: 55, st: .15, p: .5, d: .18 }); },
  ko() { const t = AU.ctx.currentTime; tone(240, t, { to: 720, st: .14, p: .3, d: .25, type: 'triangle' }); tone(720, t + .14, { to: 160, st: .35, p: .25, d: .4, type: 'triangle' });
    noise(t + .05, { type: 'lowpass', f: 900, p: .6, d: .45, rev: .3 }); [86, 90, 93].forEach((m, k) => celesta(m, t + .08 + k * .07, .8, AU.sfx)); },
  strike() { const t = AU.ctx.currentTime; for (let k = 0; k < 6; k++) tone(rand(280, 900), t + k * .03, { type: 'square', p: .05, d: .07 }); tone(190, t, { to: 80, st: .2, p: .4, d: .25 }); noise(t, { type: 'lowpass', f: 1000, p: .4, d: .2 }); },
  crash() { const t = AU.ctx.currentTime; tone(120, t, { to: 38, st: .3, p: .8, d: .38 }); noise(t, { type: 'lowpass', f: 700, p: .6, d: .35 }); },
  pickup() { const t = AU.ctx.currentTime; celesta(88, t, 1, AU.sfx); celesta(95, t + .08, 1, AU.sfx); },
  jump() { const t = AU.ctx.currentTime; noise(t, { f: 300, f2: 1500, p: .18, d: .3 }); },
  land() { const t = AU.ctx.currentTime; noise(t, { type: 'lowpass', f: 600, p: .4, d: .16 }); },
  smash() { const t = AU.ctx.currentTime; tone(880, t, { type: 'triangle', to: 600, st: .2, p: .18, d: .3, rev: .3 }); noise(t, { f: 2200, p: .3, d: .1 }); },
  empty() { const t = AU.ctx.currentTime; tone(160, t, { type: 'square', p: .04, d: .06 }); },
  over() { const t = AU.ctx.currentTime; [86, 83, 79, 74, 69].forEach((m, k) => celesta(m, t + k * .17, 1, AU.sfx)); },
  wave() { const t = AU.ctx.currentTime; [74, 78, 81, 86].forEach((m, k) => celesta(m, t + k * .08, .9, AU.sfx)); jingle(t, 2); jingle(t + .2, 2); },
};
const sfx = (name, a) => { if (AU.ctx && !AU.muted && SFX[name]) SFX[name](a); window.NisseLyd?.fx(name); };   // 'bell' and 'bang' are hooks: no sound made for them yet
const buzz = ms => { try { if (navigator.vibrate && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate(ms); } catch (e) {} };
function setMute(m) {
  AU.muted = m; store.set('sj_muted2', m);
  if (AU.master) AU.master.gain.setTargetAtTime(m ? 0 : .85, AU.ctx.currentTime, .05);
  $('muteBtn').innerHTML = m
    ? '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M2 6h3l4-3v10L5 10H2z"/><path d="M11 6l4 4M15 6l-4 4" stroke="currentColor" stroke-width="1.5"/></svg>'
    : '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M2 6h3l4-3v10L5 10H2z"/><path d="M11 5.5a3.5 3.5 0 010 5M12.8 3.8a6 6 0 010 8.4" stroke="currentColor" stroke-width="1.3" fill="none"/></svg>';
}
setMute(AU.muted);

/* ================================================================
   Game state
================================================================ */
let state = 'title';
const P = { fr: { spin: -1, flip: -1, dir: 1 }, lane: 0, duck: 0, dk: 0, z: 0, lat: 0, tLat: 0, latV: 0, speed: 0, h: 0, vh: 0, air: false, airT: 0, ramp: null, rampH: 0, inv: 0, throwCd: 0, throwAnim: 0, overT: 0, prevH: 0 };
const G = { score: 0, dist: 0, hearts: 3, ammo: 20, ammoMax: 40, ko: 0, wave: 0, chain: 0, chainT: 0, waveT: 0, shake: 0, slowT: 0, slowV: 1, T: 0, gifts: 0, turbo: 0, turboT: 0, turboDur: 4, ms: 0, d50: 0, zm: 1, zWarn: false, zIn: false, fwVolley: 0 };
const best = { v: 0 };
// ---- persistent progression
const SAVE = (() => {
  const d = { gifts: 0, lvl: 1, mset: 0, mprog: [0, 0, 0], upg: { turbo: 0, ammo: 0, magnet: 0, heart: 0 } }, sv = store.get('sj_save', null);
  if (sv) { Object.assign(d, sv); d.upg = Object.assign({ turbo: 0, ammo: 0, magnet: 0, heart: 0 }, sv.upg || {}); if (!Array.isArray(d.mprog)) d.mprog = [0, 0, 0]; }
  return d;
})();
const saveNow = () => store.set('sj_save', SAVE);
const MTYPES_ALL = [
  { k: 'gifts', t: n => `Samle ${n} gaver`, n: [30, 90, 180, 300] },
  { k: 'ko', t: n => `Slå ut ${n} tyver`, n: [3, 7, 12, 18] },
  { k: 'jump', t: n => `Hopp ${n} ganger`, n: [5, 12, 20, 30] },
  { k: 'near', t: n => `${n} «nære på»-passeringer`, n: [4, 10, 18, 30] },
  { k: 'pins', t: n => `Rams ${n} tyver som står i veien`, n: [3, 8, 14, 20] },
  { k: 'turbo', t: n => `Utløs turbo ${n} ${n > 1 ? 'ganger' : 'gang'}`, n: [1, 3, 6, 10] },
  { k: 'mega', t: n => `Treff ${n} med kjempesnøball`, n: [2, 6, 10, 16] },
  { k: 'dist', t: n => `Ak ${n} m på én tur`, n: [500, 1000, 1600, 2400] },
  { k: 'boss', t: n => `Slå ut ${n} ${n > 1 ? 'sjefstyver' : 'sjefstyv'}`, n: [1, 2, 3, 5] },
];
const MTYPES = MTYPES_ALL.filter(m => !(m.k === 'mega' && !FEATURES.mega) && !(m.k === 'boss' && !FEATURES.boss));
function missions() {
  const tier = Math.floor(SAVE.mset / 3);
  return [0, 1, 2].map(j => { const ty = MTYPES[(SAVE.mset * 3 + j) % MTYPES.length]; return { ty, j, n: Math.round(ty.n[Math.min(tier, 3)] * (tier > 3 ? 1 + (tier - 3) * .5 : 1)) }; });
}
let toastTO = 0;
function toast(h, t) { const el = $('toast'); el.innerHTML = `<b>${h}</b>${t}`; el.classList.add('on'); clearTimeout(toastTO); toastTO = setTimeout(() => el.classList.remove('on'), 2600); }
function track(k, v = 1, abs = false) {
  if (state !== 'play' || FREE) return;
  const ms = missions(); let changed = false;
  for (const m of ms) {
    if (m.ty.k !== k || SAVE.mprog[m.j] >= m.n) continue;
    const before = SAVE.mprog[m.j] | 0;
    SAVE.mprog[m.j] = abs ? Math.max(SAVE.mprog[m.j], v) : SAVE.mprog[m.j] + v; changed = true;
    const now = Math.min(m.n, SAVE.mprog[m.j] | 0);
    if (now !== before) renderMsHud(m.n <= 30 || Math.floor(now * 10 / m.n) !== Math.floor(before * 10 / m.n) || now >= m.n ? m.j : -1);
    if (SAVE.mprog[m.j] >= m.n) { SAVE.mprog[m.j] = m.n; toast('Oppdrag fullført!', m.ty.t(m.n)); buzz(20); saveNow(); }
  }
  if (changed && ms.every(m => SAVE.mprog[m.j] >= m.n)) {
    SAVE.lvl++; SAVE.mset++; SAVE.mprog = [0, 0, 0]; SAVE.gifts += 50; saveNow();
    setTimeout(() => { banner(`Nivå ${SAVE.lvl}!`, `Alle poeng ×${SAVE.lvl} · +50 gaver`); renderMsHud(); }, 1100);
  }
}
const UPG = [
  { k: 'turbo', name: 'Lengre turbo', d: l => `Turbo varer ${4 + l} sekunder`, max: 5, cost: l => 100 * 2 ** l },
  { k: 'ammo', name: 'Større snøballsekk', d: l => `Start med ${20 + l * 5} snøballer`, max: 4, cost: l => 80 * 2 ** l },
  { k: 'magnet', name: 'Gavemagnet', d: l => `Trekker gaver mot deg (styrke ${l})`, max: 5, cost: l => 120 * 2 ** l },
  { k: 'heart', name: 'Kortere jakt', d: l => `Parkvakta gir opp etter ${PHYS.stumbleWin - 2 * l} s`, max: 2, cost: l => 600 * 3 ** l },
];
function renderMeta() {
  const ms = missions().map(m => { const p = Math.min(m.n, SAVE.mprog[m.j] | 0), done = p >= m.n; return `<div class="ms${done ? ' done' : ''}"><div class="bar"><span style="width:${p / m.n * 100}%"></span></div>${m.ty.t(m.n)}<em>${p}/${m.n}</em></div>`; }).join('');
  const html = `<div class="top"><span>Nivå ${SAVE.lvl} · poeng ×${SAVE.lvl}</span><span>${SAVE.gifts} gaver</span></div>${ms}<button class="shopBtn">Butikk – bruk gavene</button>`;
  for (const id of ['metaT', 'metaO']) $(id).innerHTML = html;
  document.querySelectorAll('.shopBtn').forEach(b => b.onclick = () => { renderShop(); show('shop', true); });
}
function renderShop() {
  $('shopGifts').textContent = SAVE.gifts + ' gaver';
  $('shopList').innerHTML = UPG.map((u, i) => { const l = SAVE.upg[u.k], mx = l >= u.max, c = u.cost(l);
    return `<div class="row"><div><b>${u.name}<small>${'●'.repeat(l)}${'○'.repeat(u.max - l)}</small></b><span>${mx ? 'Maks nivå' : 'Neste: ' + u.d(l + 1)}</span></div><button data-i="${i}" ${mx || SAVE.gifts < c ? 'disabled' : ''}>${mx ? 'Maks' : c + ' gaver'}</button></div>`; }).join('');
  $('shopList').querySelectorAll('button').forEach(b => b.onclick = () => { const u = UPG[b.dataset.i], l = SAVE.upg[u.k], c = u.cost(l); if (l >= u.max || SAVE.gifts < c) return; SAVE.gifts -= c; SAVE.upg[u.k]++; saveNow(); renderShop(); renderMeta(); });
}
function bankGifts() { if (FREE) { G.gifts = 0; return; } if (G.gifts > 0) { SAVE.gifts += G.gifts; G.gifts = 0; } saveNow(); }
const bump = el => { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); };
function addTurbo(v) { if (G.turboT > 0 || state !== 'play') return; G.turbo = Math.min(1, G.turbo + v); if (G.turbo >= 1 && !FREE) startTurbo(); }
function startTurbo() {
  G.turboDur = G.turboT = 4 + SAVE.upg.turbo; G.shake = Math.max(G.shake, .45); buzz([20, 30, 40]);
  banner('TURBO!', 'Mei ned alt som står i veien'); track('turbo');
}

function resetWorld(play) {
  difficultyOn = play;
  G.seed = play && URLP.seed != null && !G.seedUsed ? (G.seedUsed = true, URLP.seed) : (1 + Math.random() * 2147483000) | 0;
  if (play && RACE) G.seed = CFG.seed || RACE_SEED[LV.id] || 24011;   // the same course every time, so times can be compared
  runSalt = G.seed % 1000000;
  GEN = newGen(G.seed, LV.theme ? 'park' : LV.id); spReset(play && !FREE ? G.seed : null, LV.id); if (!play || FREE) GEN.noSP = true;
  Object.assign(P, { spBoost: 0, big: null, loop: null, trick: 0, gH: undefined, onRoof: false, climbT: -1, climbH0: 0, soft: false, spinT: 0, lf0: 0, ltT: 9, rocketT: 0, magT: 0, shieldT: 0, qLane: 0, jumpBuf: 0, landT: -9, duckEndT: -9, lane: 0, duck: 0, dk: 0, sv: 0, z: 0, lat: 0, tLat: 0, latV: 0, speed: play ? PHYS.startSpeed : 17, h: 0, vh: 0, air: false, airT: 0, ramp: null, rampH: 0, inv: 0, throwCd: 0, throwAnim: 0, overT: 0 });
  Object.assign(G, { score: 0, dist: 0, hearts: 3 + SAVE.upg.heart, ammo: 20 + SAVE.upg.ammo * 5, ammoMax: 40 + SAVE.upg.ammo * 5, ko: 0, wave: 0, chain: 0, chainT: 0, waveT: 0, shake: 0, slowT: 0, slowV: 1, gifts: 0, turbo: 0, turboT: 0, ms: 0, d50: 0, zm: 1, zWarn: false, zIn: false, fwVolley: 0, nappet: 0, lastNear: null, rowPtr: 0, passed: [], ruleBreaks: 0, chunkNow: null, danger: 0, pads: 0, loopK: 0, loopS: null, chaseIntro: 0, caught: false, stumbles: 0 });
  coins.length = 0; megas.splice(0).forEach(m => { m.it.used = false; m.it.m.visible = false; }); P.hold = 0; P.manual = false;
  pins.splice(0).forEach(freePin);
  pickups.splice(0).forEach(p => { p.it.used = false; p.it.g.visible = false; });
  crates.splice(0).forEach(c => { c.it.used = false; c.it.m.visible = false; });
  snowballs.splice(0).forEach(s => { s.it.used = false; s.it.m.visible = false; });
  debris.splice(0).forEach(d => d.done && d.done());
  traps.splice(0).forEach(t => { t.it.used = false; t.it.g.visible = false; });
  freeGroomers(); oncomingReset(); trafficReset(); freeCrossers(); freeMachines(); freeTeams(); freePads(); clearSPVis(); $('spg').classList.remove('on');
  bubbles.splice(0).forEach(b => b.el.remove());
  runners.forEach(r => freeRunner(r));
  pInner.rotation.set(0, 0, 0); pInner.position.set(0, 0, 0); playerTrail.reset(); runners.forEach(r => r.trail.reset());
  chunks.forEach(c => c.clear()); chunks.forEach(c => c.index = -99999);
  ensureChunks(true);
  spawnWave(true);
  resetMountains();
  camInit = true;
  if (GFX) GFX.reset();
}

function freeRunner(r) {
  for (let i = debris.length - 1; i >= 0; i--) if (debris[i].owner === r) { const d = debris[i]; debris.splice(i, 1); d.done && d.done(); }
  r.root.scale.setScalar(1); r.boss = false;
  r.active = false; r.state = 'off'; r.root.visible = r.blob.visible = false;
  if (r.person.root.parent !== r.inner) { r.inner.add(r.person.root); }
  r.person.root.position.set(0, .36, .08); r.person.root.rotation.set(0, 0, 0); r.inner.rotation.set(0, 0, 0);
}
function spawnWave(first) {
  if (FREE) return;
  G.wave++;
  const boss = FEATURES.boss && !first && G.wave % 3 === 0;
  const n = boss ? 1 : (G.wave >= 4 ? 3 : 2), hp = boss ? 6 + G.wave : Math.min(2 + Math.floor((G.wave - 1) / 2), 5);
  for (let i = 0; i < n; i++) {
    const r = runners[i]; freeRunner(r);
    Object.assign(r, {
      active: true, state: 'ride', hp, maxHp: hp, z: P.z - (first ? 28 + i * 9 : 115 + i * 10), lat: (i - (n - 1) / 2) * 4.2, phase: rand(0, 6),
      baseGap: 19 + i * 8, toss: rand(2.5, 4.5), wob: 0, dodge: 0, latV: 0, lane: (i - (n - 1) / 2) * 3.5, laneT: undefined, laneCd: rand(1.5, 3) + i, hopT: 0, flash: 0, talk: rand(1.5, 4) + i * 2, slip: 0
    });
    r.inner.rotation.y = 0;
    r.root.visible = r.blob.visible = true; r.trail.reset();
    r.boss = boss; r.root.scale.setScalar(boss ? 1.5 : 1); if (boss) { r.baseGap = 17; r.toss = 1.5; r.lane = 0; }
  }
  if (!first) { boss ? banner('Sjefstyven!', 'Han tåler mye – lad opp en kjempesnøball') : banner(`Bølge ${G.wave}`, n > 2 ? 'Tre tyver nå. De er sinte.' : 'Tyvene er tilbake!'); sfx('wave'); }
}

/* ================================================================
   UI helpers
================================================================ */
const popsEl = $('pops'), pops = [];
const _pv = new THREE.Vector3();
const PHONE_KEEPS = /NISSE|BOM|TRUFFET|SNØBALL|SEKKEN|TYV|PASS DEG|FOR SENT|360|SALTO|FULLTREFFER|SKJEV/i;   // what you need to know while riding
const laneY = () => innerHeight * (innerHeight <= 430 ? .30 : .232);   // under the stretch name, still well above where you look
function pop(text, p, cls = '') {
  if (isTouch && FREE && !PHONE_KEEPS.test(text)) return;
  while (pops.length) pops.shift().el.remove();          // one text on screen at a time
  const el = document.createElement('div'); el.className = 'pop ' + cls + (isTouch ? ' lane' : ''); el.textContent = text; popsEl.appendChild(el);
  pops.push({ el, p: p.clone(), t: 0, rot: rand(-8, 8), lane: isTouch ? laneY() : 0 });
}
function updatePops(dt) {
  const W = innerWidth, H = innerHeight;
  // keep clear of the other centre texts: below the stretch name while it shows, and below the jump length
  let floor = 0; if (pops.length) { const rc = $('raceClock'); if (rc && rc.offsetParent) floor = rc.getBoundingClientRect().bottom + 30; /* never up over the race clock either */ for (const id of ['banner', 'jumpLen']) { const e = $(id); if (e && (id === 'banner' ? e.classList.contains('on') : !e.classList.contains('hidden'))) floor = Math.max(floor, e.getBoundingClientRect().bottom + 22); } }
  for (let i = pops.length - 1; i >= 0; i--) {
    const o = pops[i]; o.t += dt; o.p.y += dt * 1.6;
    _pv.copy(o.p).project(camera);
    const k = o.t < .12 ? o.t / .12 * 1.3 : 1.3 - Math.min(.3, (o.t - .12) * 1.5);
    const a = o.t > .65 ? 1 - (o.t - .65) / .3 : 1;
    if (o.lane) { o.el.style.transform = `translate(${W / 2}px,${Math.max(o.lane, floor)}px) translate(-50%,-50%)`; o.el.style.opacity = Math.max(0, a); if (o.t > .95) { o.el.remove(); pops.splice(i, 1); } continue; }
    o.el.style.transform = `translate(${(_pv.x * .5 + .5) * W}px,${Math.max((-_pv.y * .5 + .5) * H, floor)}px) translate(-50%,-50%) rotate(${o.rot}deg) scale(${k})`;
    o.el.style.opacity = Math.max(0, a);
    if (o.t > .95 || _pv.z > 1) { o.el.remove(); pops.splice(i, 1); }
  }
}
/* "DU" over your own sled: the others look like you, so say which one is yours — through the countdown and the first seconds, the whole run with friends */
const meTag = (() => {
  const c = document.createElement('canvas'); c.width = 192; c.height = 128; const x = c.getContext('2d');
  x.fillStyle = '#ffcf5a'; x.beginPath(); x.roundRect(28, 8, 136, 74, 37); x.fill();
  x.beginPath(); x.moveTo(78, 80); x.lineTo(114, 80); x.lineTo(96, 112); x.closePath(); x.fill();
  x.fillStyle = '#14204a'; x.font = '800 52px Inter, system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('DU', 96, 47);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false, depthWrite: false, fog: false }));
  sp.scale.set(.6, .4, 1); sp.position.set(0, 1.42, 0); /* just over the hat: higher, and the chase camera put it over the rider ahead */ sp.renderOrder = 20; sp.visible = false; player.add(sp); return sp;
})();
function updateMeTag() {
  const mp = typeof MP !== 'undefined' && MP.on && MP.peers && MP.peers.size > 0;
  const live = FREE && (RACE || mp) && (state === 'play' || state === 'paused') && !PICK;
  const a = !live ? 0 : mp ? .9 : RC.count > 0 ? 1 : clamp(3 - (RC.t || 0), 0, 1);
  meTag.visible = a > .01; meTag.material.opacity = a;
}
let bannerTO = 0;
function banner(h, p) {
  const b = $('banner'); b.querySelector('h3').textContent = h; b.querySelector('p').textContent = p;
  b.classList.add('on'); clearTimeout(bannerTO); bannerTO = setTimeout(() => b.classList.remove('on'), 2200);
}
const heartSVG = '<svg viewBox="0 0 24 24"><path fill="#e8453a" d="M12 21s-7.5-4.6-9.6-9.2C.9 8.4 3 4.5 6.7 4.5c2.1 0 3.6 1.2 4.4 2.5.8-1.3 2.3-2.5 4.4-2.5 3.7 0 5.8 3.9 4.3 7.3C19.5 16.4 12 21 12 21z"/><path fill="#fff" opacity=".35" d="M6.5 7c-1.5.2-2.4 1.6-2 3 .1.4.7.3.7-.1 0-1 .6-1.8 1.5-2 .4-.1.3-.9-.2-.9z"/></svg>';
let hudCache = {};
const hudEl = { dBar: $('hearts').querySelector('i'), pBar: $('pwr').querySelector('i'), pTxt: $('pwr').querySelector('span') };
// the three missions, small, in the top-right corner while you ride
function renderMsHud(bumpJ = -1) {
  $('msHud').innerHTML = missions().map(m => { const pr = Math.min(m.n, SAVE.mprog[m.j] | 0), done = pr >= m.n;
    return `<div class="${done ? 'done' : ''}${m.j === bumpJ ? ' msb' : ''}">${m.ty.t(m.n)}<b>${done ? '✓' : pr + '/' + m.n}</b></div>`; }).join('');
}
function hud() {
  const sc = Math.floor(G.score);
  if (hudCache.s !== sc) { $('score').textContent = sc.toLocaleString('nb-NO'); hudCache.s = sc; }
  const dm = Math.floor(G.dist);
  if (FREE) { const bb = $('boostBtn'), f = Math.round(G.turbo * 50) / 50; if (hudCache.bf !== f) { hudCache.bf = f; bb.style.setProperty('--f', f); bb.classList.toggle('ready', f >= SPEEDY.boostMin); } }
  if (hudCache.d !== dm) { $('dist').textContent = (RACE ? Math.min(dm, RACE_LEN) + ' / ' + RACE_LEN : dm) + ' m' + (FREE ? ' · ' + G.gates + ' porter' : ' · bølge ' + G.wave); hudCache.d = dm; }
  updateMeTag();
  /* v2 HUD: speed, race progress, hint */
  { const kmh = Math.round(Math.abs(P.speed || 0) * 3.6); if (hudCache.kmh !== kmh) { hudCache.kmh = kmh; $('spdN').textContent = kmh; $('spdF').style.width = clamp(kmh / 150, 0, 1) * 100 + '%'; }
    if (hudCache.ge !== G.gifts) { hudCache.ge = G.gifts; $('spdEN').textContent = G.gifts; }
    if (RACE) { const pr = clamp(dm / RACE_LEN, 0, 1), pm = Math.min(dm, RACE_LEN);
      if (hudCache.pm !== pm) { hudCache.pm = pm; $('progM').textContent = pm; $('progL').textContent = RACE_LEN; $('progF').style.width = pr * 100 + '%'; for (const u of $('prog').querySelectorAll('u')) u.classList.toggle('on', pr >= +u.dataset.p); } }
    const hOn = state === 'play' && FREE && !(RACE && RC.count > 0) && (G.runT || 0) < 8 && store.get('hint2', 0) < 3;
    if (hudCache.hn !== hOn) { if (hudCache.hn && !hOn) store.set('hint2', store.get('hint2', 0) + 1); hudCache.hn = hOn; $('ctlHint').classList.toggle('on', hOn); } }
  const dOn = G.danger > 0;
  if (hudCache.h !== dOn) { $('hearts').classList.toggle('on', dOn); hudCache.h = dOn; }
  if (dOn) hudEl.dBar.style.width = (G.danger / stumbleWin() * 100) + '%';
  const pw = P.rocketT > 0 ? 'rocket' : P.magT > 0 ? 'magnet' : '';
  if (hudCache.pw !== pw) { const el = $('pwr'); el.className = 'pill' + (pw ? ' on ' + pw : ''); hudEl.pTxt.textContent = pw === 'rocket' ? 'Rakettkjelke' : 'Magnet'; hudCache.pw = pw; }
  if (pw) hudEl.pBar.style.width = (pw === 'rocket' ? P.rocketT / 6 : P.magT / 10) * 100 + '%';
  if (hudCache.g !== G.gifts) { $('giftN').textContent = G.gifts; bump($('giftsH')); hudCache.g = G.gifts; }
  const tb = Math.round(G.turbo * 100);
  if (hudCache.t !== tb) { $('turboBar').firstElementChild.style.width = tb + '%'; hudCache.t = tb; }
  if (hudCache.to !== (G.turboT > 0)) { hudCache.to = G.turboT > 0; $('turboBar').classList.toggle('on', hudCache.to); }
  const balls = FREE ? G.balls || 0 : G.ammo;
  if (hudCache.a !== balls) { $('ammoN').textContent = $('fireN').textContent = balls; $('ammo').classList.toggle('low', balls <= (FREE ? 1 : 5)); $('fireBtn').classList.toggle('empty', FREE && !balls); hudCache.a = balls; }
  const m = mult();
  if (hudCache.m !== m) { const c = $('combo'); c.textContent = 'x' + m; c.classList.toggle('on', m > 1); hudCache.m = m; }
  let gap = Infinity; for (const r of runners) if (r.active && r.state === 'ride') gap = Math.min(gap, P.z - r.z);
  const tr = $('track');
  if (gap > 42 && gap < Infinity) { tr.textContent = `Tyvene ↑ ${Math.round(gap)} m`; tr.classList.add('on'); } else tr.classList.remove('on');
}
const mult = () => Math.min(5, 1 + Math.floor(G.chain / 2));
function addScore(base, p, word, cls) {
  G.chain++; G.chainT = 3;
  const v = base * mult() * SAVE.lvl * (G.zm || 1); G.score += v;
  if (word) pop(word, p, cls);
  if (base >= 100) bump($('score'));
  return v;
}
function flash() { const f = $('flash'); f.style.transition = 'none'; f.style.opacity = 1; requestAnimationFrame(() => { f.style.transition = 'opacity .5s'; f.style.opacity = 0; }); }
const show = (id, on) => $(id).classList.toggle('hidden', !on);

/* ================================================================
   Input
================================================================ */
const keys = { l: 0, r: 0, fire: 0, mouse: 0, btn: 0, brake: 0, tuck: 0 };
function toggleDbg() { DBG.on = !DBG.on; $('dbgO').classList.toggle('hidden', !DBG.on); }
// triple tap in the top-left corner toggles the debug overlay (phones have no keyboard)
const tripleTap = [];
addEventListener('pointerdown', e => {
  if (e.clientX > 90 || e.clientY > 90) return;
  const now = performance.now(); tripleTap.push(now); while (tripleTap.length && now - tripleTap[0] > 700) tripleTap.shift();
  if (tripleTap.length >= 3) { tripleTap.length = 0; toggleDbg(); }
}, { capture: true });
function runLog() { try { return JSON.parse(localStorage.getItem('sj_runlog') || '[]'); } catch (e) { return []; } }
function saveRun() {
  const h = G.lastHit || {};
  const entry = { when: new Date().toISOString(), level: LV.id, seed: G.seed, dist: G.dist | 0, time: +(G.runT || 0).toFixed(1), score: G.score | 0, cause: h.what || 'ukjent', lane: h.lane, hitAt: h.dist, visibleBeforeHit: h.visible, hits: G.hits || [] };
  try { const l = runLog(); l.push(entry); localStorage.setItem('sj_runlog', JSON.stringify(l.slice(-50))); } catch (e) {}
}
function updateDbg() {
  if (!DBG.on) return;
  const h = G.lastHit, l = runLog(), last = l[l.length - 1];
  $('dbgO').textContent =
    `FPS ${DBG.fps.toFixed(0)}  kvalitet ${DBG.quality}  dpr ${DPR.toFixed(2)}\n` +
    `fart ${P.speed.toFixed(1)}  distanse ${G.dist.toFixed(0)} m  tid ${(G.runT || 0).toFixed(1)} s\n` +
    `bane ${CTRL.lanes ? P.lane : P.lat.toFixed(1)}  jager ${G.danger.toFixed(1)}  juv ${zoneW(P.z).toFixed(2)}\n` +
    `frø ${G.seed}  chunk ${G.chunkNow ? `${G.chunkNow.id}${G.chunkNow.mirror ? ' (speil)' : ''}${G.chunkNow.varied ? ' (variant)' : ''} · tier ${G.chunkNow.tier}` : '–'}\n` +
    `tak ${P.climbT >= 0 ? 'klatrer' : P.onRoof ? 'på taket' : 'bakke'}  spann aktive ${teams.filter(t => t.active).length}/${teams.length}  siste nære på ${G.lastNear || '–'}  nappet ${G.nappet || 0}\n` +
    `regelbrudd ${G.ruleBreaks || 0}  chunks ${GEN ? GEN.stats.chunks : 0}  skjøter m/slakk ${GEN ? GEN.stats.slackJoints : 0}  ulovlige chunks ${GEN ? chunkLib(GEN.lv).bad.length : 0}\n` +
    `sist truffet: ${h ? `${h.what}, bane ${h.lane}, ${h.dist} m, synlig ${h.visible ?? '?'} s` : '–'}\n` +
    `forrige tur: ${last ? `${last.dist} m, ${last.time} s, ${last.cause}` : '–'}  (${l.length} lagret)`;
}
function setQuality(q, silent) {
  if (GFX) return;                       // SnowFX has its own profiles and governor
  DBG.quality = q; try { localStorage.setItem('sj_quality', q); } catch (e) {}
  if (q !== 'low') return;
  DPR = Math.min(DPR, 1); renderer.setPixelRatio(DPR); resize();
  bloom.enabled = false; moon.castShadow = false;
  snowGeo.setDrawRange(0, Math.floor(SNOWN * .5));
  fx.n = Math.floor(fx.n * .6); fx.size.fill(0, fx.n); fx.life.fill(0, fx.n);
  if (!silent) toast('Lav grafikk', 'Slått på for jevnere bilde');
}
addEventListener('keydown', e => {
  if ((e.code === 'KeyD' && e.shiftKey) || e.code === 'Backquote' || e.code === 'IntlBackslash') { toggleDbg(); e.preventDefault(); return; }
  if (PICK) {
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') pickFocus(chooser3d.focus - 1);
    else if (e.code === 'ArrowRight' || e.code === 'KeyD') pickFocus(chooser3d.focus + 1);
    else if (e.code === 'Enter' || e.code === 'Space') closeChooser(true);
    else if (e.code === 'Escape') closeChooser(false);
    else return;
    e.preventDefault(); return;
  }
  if (menuOpen()) { if (e.code === 'Escape') closeMenu(); return; }
  if (!$('calendar').classList.contains('hidden')) { if (e.code === 'Escape') showCalendar(false); return; }
  if (!$('shop').classList.contains('hidden')) { if (e.code === 'Escape' || e.code === 'Enter') show('shop', false); return; }
  switch (e.code) {
    case 'ArrowLeft': case 'KeyA': if (CTRL.lanes) { if (!e.repeat) laneTo(-1); } else keys.l = 1; break;
    case 'ArrowRight': case 'KeyD': if (CTRL.lanes) { if (!e.repeat) laneTo(1); } else keys.r = 1; break;
    case 'ArrowDown': case 'KeyS': if (FREE) keys.tuck = 1; if (state === 'play' && !e.repeat) duck(); break;
    case 'Space': case 'KeyJ':
      if (state === 'play') { if (!keys.fire) tryThrow(); keys.fire = 1; } else if (state === 'title' || state === 'over') startGame(); break;
    case 'ArrowUp': case 'KeyW': if (state === 'play') { if (!e.repeat) jump(); } else if (state === 'title' || state === 'over') startGame(); break;
    case 'Enter': if (state === 'title') cinematicStart(() => startGame(true)); else if (state === 'over') startGame(false); else if (state === 'paused') resume(); break;
    case 'ShiftLeft': case 'ShiftRight': case 'KeyB': case 'KeyX': if (FREE) { if (!e.repeat) fireBoost(); } else keys.brake = 1; break;
    case 'KeyZ': case 'KeyC': if (FREE && state === 'play' && !e.repeat) throwBall(); break;
    case 'KeyP': case 'Escape': if (state === 'play') pause(); else if (state === 'paused') resume(); break;
    default: return;
  }
  e.preventDefault();
});
addEventListener('keyup', e => {
  if (e.code === 'ArrowDown' || e.code === 'KeyS') keys.tuck = 0;
  if (e.code === 'ArrowLeft' || e.code === 'KeyA') keys.l = 0;
  if (e.code === 'ArrowRight' || e.code === 'KeyD') keys.r = 0;
  if (['Space', 'KeyJ'].includes(e.code)) keys.fire = 0;
  if (['ShiftLeft', 'ShiftRight', 'KeyB'].includes(e.code)) keys.brake = 0;
});
// phone controls in free run and race. The stick appears where the left thumb lands.
const stick = { id: null, x: 0, cx: 0, cy: 0 }, STICK_R = 54, STICK_DEAD = 7;
function stickDown(e) {
  if (stick.id !== null || e.clientX > innerWidth * .56 || e.clientY < innerHeight * .3) return;
  e.preventDefault();
  stick.id = e.pointerId; stick.cx = clamp(e.clientX, 70, innerWidth); stick.cy = clamp(e.clientY, 70, innerHeight - 70); stick.x = 0;
  const s = $('stick'); s.classList.add('on'); s.style.left = (stick.cx - 64) + 'px'; s.style.bottom = (innerHeight - stick.cy - 64) + 'px';
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  stickMove(e);
}
function stickMove(e) {
  if (e.pointerId !== stick.id) return;
  let dx = e.clientX - stick.cx;
  if (Math.abs(dx) > STICK_R * 1.25) { stick.cx = e.clientX - Math.sign(dx) * STICK_R * 1.25; dx = e.clientX - stick.cx; $('stick').style.left = (stick.cx - 64) + 'px'; }   // the base follows a thumb that wanders, so turning back is instant
  const m = clamp((Math.abs(dx) - STICK_DEAD) / (STICK_R - STICK_DEAD), 0, 1);
  stick.x = Math.sign(dx) * Math.pow(m, 1.5);                      // gentle near the middle for fine aiming
  $('knob').style.transform = `translateX(${clamp(dx, -STICK_R, STICK_R)}px)`;
}
function stickEnd() {
  stick.id = null; stick.x = 0;
  const s = $('stick'); s.classList.remove('on'); s.style.left = s.style.bottom = ''; $('knob').style.transform = '';
}
// touch: drag anywhere to steer, quick tap to throw. Mouse: click to throw.
const TAP_MAX_MS = 220, TAP_MAX_MOVE = 12;                       // a tap: short and almost still
const swipeMin = () => Math.max(32, Math.min(innerWidth, 700) * .075); // a swipe: at least this far
const touch = { id: null, x0: 0, y0: 0, lat0: 0, t0: 0, moved: 0, jumped: false };
canvas.addEventListener('pointerdown', e => {
  if (state !== 'play') return;
  if (FREE && e.pointerType !== 'mouse') { stickDown(e); return; }
  if (e.pointerType === 'mouse') { if (e.button === 0) { tryThrow(); keys.mouse = 1; } return; }
  if (touch.id !== null) { tryThrow(); return; } // second finger = throw
  touch.id = e.pointerId; touch.x0 = e.clientX; touch.y0 = e.clientY; touch.lat0 = P.tLat; touch.t0 = performance.now(); touch.moved = 0; touch.jumped = false; touch.rt = touch.t0; touch.ry = e.clientY; touch.rx = e.clientX; touch.sx = e.clientX; touch.sy = e.clientY; touch.done = false;
  clearTimeout(touch.bt); if (FEATURES.brake) touch.bt = setTimeout(() => { if (touch.id !== null && touch.moved < TAP_MAX_MOVE) { touch.brake = touch.braked = true; buzz(8); } }, 260);
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
});
canvas.addEventListener('pointermove', e => {
  if (FREE && e.pointerType !== 'mouse') { stickMove(e); return; }
  if (e.pointerId !== touch.id) return;
  if (CTRL.lanes) {     // swipe: exactly one action per swipe (left/right = one lane, up = jump, down = duck)
    const dx = e.clientX - touch.sx, dy = e.clientY - touch.sy, ax = Math.abs(dx), ay = Math.abs(dy), th = swipeMin();
    touch.moved = Math.max(touch.moved, ax, ay); if (touch.moved >= TAP_MAX_MOVE) touch.brake = false;
    if (touch.done) return;   // lift the finger for the next move
    if (ax > th && ax > ay * 1.15) { laneTo(dx > 0 ? 1 : -1); touch.done = true; touch.doneDir = 'x'; touch.doneSign = Math.sign(dx); touch.ex = e.clientX; touch.ey = e.clientY; touch.jumped = true; }
    else if (ay > th && ay > ax * 1.15) { if (dy < 0) jump(); else duck(); touch.done = true; touch.doneDir = 'y'; touch.doneSign = Math.sign(dy); touch.ex = e.clientX; touch.ey = e.clientY; touch.jumped = true; }
    return;
  }
  const dx = e.clientX - touch.x0; touch.moved = Math.max(touch.moved, Math.abs(dx));
  const now = performance.now();   // quick upward flick = jump, also in the middle of a steering drag
  if (now - touch.rt > 170) { touch.rt = now; touch.ry = e.clientY; touch.rx = e.clientX; }
  const up = touch.ry - e.clientY;
  if (up > 42 && up > Math.abs(e.clientX - touch.rx) * 1.1 && now - (touch.jt || 0) > 350) { touch.jt = now; touch.jumped = true; jump(); }
  if (FREE && -up > 42 && -up > Math.abs(e.clientX - touch.rx) * 1.1 && now - (touch.jt || 0) > 250) { touch.jt = now; touch.jumped = true; duck(); }
  const sens = (FREE ? 32 : 15) / Math.min(innerWidth, 700);
  if (FREE) P.sv = 0;   // a finger places the sled itself
  const lm = latMax(P.z); P.tLat = clamp(touch.lat0 + dx * sens, -lm, lm);
  if (Math.abs(P.tLat) >= lm) { touch.x0 = e.clientX; touch.lat0 = P.tLat; }
});
const endTouch = e => {
  if (e.pointerId === stick.id) { stickEnd(); return; }
  if (e.pointerType === 'mouse') { keys.mouse = 0; return; }
  if (e.pointerId !== touch.id) return;
  if (performance.now() - touch.t0 < TAP_MAX_MS && touch.moved < TAP_MAX_MOVE && !touch.jumped && !touch.braked) tryThrow();
  clearTimeout(touch.bt); touch.brake = false; touch.braked = false;
  touch.id = null;
};
canvas.addEventListener('pointerup', endTouch); canvas.addEventListener('pointercancel', endTouch);
const fb = $('fireBtn');
fb.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); keys.btn = 1; fb.classList.add('press'); if (FREE) throwBall(); else tryThrow(); });
const fbUp = () => { keys.btn = 0; fb.classList.remove('press'); };
fb.addEventListener('pointerup', fbUp); fb.addEventListener('pointercancel', fbUp); fb.addEventListener('pointerleave', fbUp);
$('boostBtn').addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); fireBoost(); });
const tb = $('tuckBtn');
tb.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); if (FREE && P.air && P.airT > .08) { freeTrick('flip'); return; } keys.tuck = 1; tb.classList.add('on'); try { tb.setPointerCapture(e.pointerId); } catch (_) {} });
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) tb.addEventListener(ev, () => { keys.tuck = 0; tb.classList.remove('on'); });
$('jumpBtn').addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); $('jumpBtn').classList.add('down'); if (FREE && P.air && P.airT > .08) freeTrick('spin'); else jump(); });
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) $('jumpBtn').addEventListener(ev, () => $('jumpBtn').classList.remove('down'));
$('shopClose').onclick = () => show('shop', false);
addEventListener('contextmenu', e => e.preventDefault());
$('startBtn').onclick = () => openMap(); $('freeBtn').onclick = () => { leaveCourse(); startGame(true, true); }; $('trollBtn').onclick = () => { auInit(); startTheme(TS_COURSE); }; $('nisekoBtn').onclick = () => { auInit(); loadNiseko().then(() => { if (state === 'title') startTheme(NI_COURSE); }); }; $('grindelBtn').onclick = () => { auInit(); loadGrindelwald().then(() => { if (state === 'title') startTheme(GW_COURSE); }); }; $('zermattBtn').onclick = () => { auInit(); loadZermatt().then(() => { if (state === 'title') startTheme(ZM_COURSE); }); }; $('dolomitteneBtn').onclick = () => { auInit(); loadDolomittene().then(() => { if (state === 'title') startTheme(DL_COURSE); }); }; $('floyenBtn').onclick = () => { auInit(); loadBergen().then(() => { if (state === 'title') startTheme(FL_COURSE); }); }; $('hoppBtn').onclick = () => { auInit(); startTheme(HOPP_COURSE); }; $('lofotenBtn').onclick = () => { auInit(); loadLofoten2().then(() => { if (state === 'title') startTheme(LOFOTEN_COURSE); }); }; $('raceBtn').onclick = () => { leaveCourse(); startGame(true, 'race'); };
$('raceAgain').onclick = () => startGame(false, 'race'); $('raceQuit').onclick = () => { const day = CFG.n, ret = MAP.ret; show('raceEnd', false); toTitle(); if (day) showCalendar(true); else if (ret) openMap(); };
$('splashPick').addEventListener('click', e => { const b = e.target.closest('.pv'); if (b) setSplashVariant(+b.dataset.i); });
const menuOpen = () => !$('menu').classList.contains('hidden');
function openMenu() { if (state !== 'title' || PICK) return; auInit(); show('menu', true); try { renderMeta(); } catch (e) {} $('menuClose').focus({ preventScroll: true }); }
function closeMenu() { show('menu', false); }
$('menuBtn').onclick = openMenu; $('menuClose').onclick = closeMenu;
$('menu').addEventListener('click', e => { if (e.target === $('menu')) closeMenu(); });
$('menu').addEventListener('click', e => { const b = e.target.closest('button'); if (b && !b.classList.contains('lvl') && b.id !== 'menuBtn' && b.id !== 'menuClose' && !b.classList.contains('shopBtn')) setTimeout(closeMenu, 0); });
$('heroBtn').onclick = () => { auInit(); openChooser(); }; $('heroDone').onclick = () => closeChooser(true);
$('pickPrev').onclick = () => pickFocus(chooser3d.focus - 1); $('pickNext').onclick = () => pickFocus(chooser3d.focus + 1);
renderHeroPick();
$('calBtn').onclick = () => showCalendar(true); $('calClose').onclick = () => showCalendar(false);
$('calTest').onclick = () => { calAll = !calAll; renderCalendar(); };
$('calGrid').addEventListener('click', e => { const d = e.target.closest('.door'); if (d && !d.disabled) { auInit(); startDay(+d.dataset.n); } });
$('tipsBtn').onclick = () => { tipSeen = {}; store.set('sj_tips', tipSeen); $('tipsBtn').textContent = 'Tipsene vises på nytt'; setTimeout(() => $('tipsBtn').textContent = 'Vis tips igjen', 1800); }; $('againBtn').onclick = () => startGame(false);
$('pauseBtn').onclick = pause; $('resumeBtn').onclick = resume;
$('quitBtn').onclick = () => { const ret = MAP.ret; show('pause', false); toTitle(); if (ret && !CFG.n) openMap(); };
$('muteBtn').onclick = () => { auInit(); store.set('sj_muteChoice', true); setMute(!AU.muted); if (state === 'title') { if (AU.muted) SplashSong.fadeOut(); else SplashSong.play(); } };
$('muteBtn2').onclick = () => { auInit(); setMute(!AU.muted); };
const lydLabel = () => { $('nisseLydBtn').textContent = 'Lyd: ' + (window.NisseLyd && NisseLyd.on ? 'på' : 'av'); };
$('nisseLydBtn').onclick = () => { if (window.NisseLyd) NisseLyd.toggle(); lydLabel(); }; lydLabel();
const musikkLabel = () => { $('musikkBtn').textContent = 'Musikk: ' + (window.NisseLyd && NisseLyd.musicOn ? 'på' : 'av'); };
$('musikkBtn').onclick = () => { if (window.NisseLyd) NisseLyd.toggleMusic(); musikkLabel(); }; musikkLabel();
document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'play') pause(); });
function updateCtrlUI() {
  $('ctrlBtn').style.display = FEATURES.freeSteer ? '' : 'none';
  $('ctrlBtn').textContent = CTRL.lanes ? 'Styring: tre baner · bytt til fri' : 'Styring: fri · bytt til baner';
  $('hint').textContent = CTRL.lanes
    ? (isTouch ? 'Sveip ← → bytt bane · ↑ hopp · ↓ dukk · trykk for å kaste' : '← → bytt bane · ↑ hopp · ↓ dukk · mellomrom kast')
    : (isTouch ? 'Dra for å styre · sveip opp for hopp · hold snøballknappen for kjempesnøball' : '← → styr · ↑ hopp · mellomrom kast · hold inne for kjempesnøball');
  document.body.classList.toggle('lanes', CTRL.lanes);
}
$('ctrlBtn').onclick = () => { if (!FEATURES.freeSteer) return; CTRL.lanes = !CTRL.lanes; try { localStorage.setItem('sj_lanes', CTRL.lanes ? '1' : '0'); } catch (e) {} updateCtrlUI(); if (state === 'title') resetWorld(false); };
updateCtrlUI();

function setFree(on, race = false) {
  stickEnd();   // call before resetWorld: the track is built from these
  RACE = race; document.body.classList.toggle('race', race);
  FREE = on; CTRL.lanes = !on; updateCtrlUI();
  document.body.classList.toggle('free', on);
  $('pauseLede').textContent = on ? 'Pust ut. Bakken venter.' : 'Pust ut. Tyvene venter (ikke egentlig).';
  keys.l = keys.r = 0; P.sv = 0;
  santaReset(); P.missT = 0; P.fr = { spin: -1, flip: -1, dir: 1 }; P.frRamp = false; P.airG = 0; P.hj = null; fightReset(); G.finalJump = null; G.longest = 0; $('jumpLen').classList.add('hidden'); P.fb = undefined; P.fj = undefined; G.camYaw = 0; P.carve = 0; P.tuck = false; keys.tuck = 0; P.boostT = 0; RC.draft = 0; RC.drafting = false; P.fbPeak = 0; P.hengAt = -1; P.lipAt = -1; G.hops = 0; G.camU = 0; G.camY = undefined; G.gateRun = 0; G.gates = 0; G.misses = 0; G.stretch = 'start'; G.tricks = 0; pInner.position.set(0, 0, 0);
}
/* Every model pack that used to be a <script> in index.html (lofoten, hoppbakken, floyen, fjell, snowmobile, biler, houses) is fetched in the
   background from boot, and startGame() does not begin until ALL of them are in: whatever the course, the connection or the order the player
   clicks in, everybody starts with exactly the same world. A slow connection only means a longer wait. Each loader resolves even if its file
   is missing (it then falls back as the code always did), so this never hangs. */
let packsReady = false, packsAsked = null;
function loadAllPacks() {
  if (packsReady) return Promise.resolve();
  return packsAsked || (packsAsked = Promise.all([loadBaseModels(), loadSnowmobile(), loadBiler(), loadArch()]).then(() => { packsReady = true; }));
}
function startGame(fromTitle = true, free = false) {
  if (!packsReady) { loadAllPacks().then(() => startGame(fromTitle, free)); return; }
  SplashSong.fadeOut();
  setFree(!!free, free === 'race');
  ShopSnow.stop();
  auInit();
  show('title', false); show('over', false); show('pause', false); show('hud', true); document.body.classList.add('playing');
  $('newbest').classList.add('hidden');
  resetWorld(true);
  raceReset();
  state = 'play'; hudCache = {};
  if (RACE) { $('banner').classList.remove('on'); }   // the countdown says what to do
  else if (FREE) banner('Fri kjøring', isTouch ? 'Venstre tommel svinger · knappene til høyre' : '← → sving · ↓ fart · X boost · ↑ hopp · i lufta: mellomrom = 360, ↓ = salto');
  else banner('Ta dem!', 'Treff tyvene · snubler du to ganger, tar parkvakta deg');
  G.intro = fromTitle && !FREE ? 2.6 : 0; G.chaseIntro = G.intro + 1.6;   // the keeper is right behind you at the start, then drops back
  chaser.gap = 3.9; chaser.hist.length = 0; renderMsHud();
  G.runT = 0; G.lastHit = null; G.hits = []; DBG.probeT = 0; DBG.probeN = 0;
  if (URLP.at != null && !G.atUsed) {   // ?seed=X&at=Y: jump straight to that spot of the course
    G.atUsed = true; const d0 = Math.max(0, URLP.at - 60);
    P.z = -d0; G.dist = d0; P.speed = PHYS.speedAt(d0, zoneW(P.z), LV);
    chunks.forEach(c => c.clear()); chunks.forEach(c => c.index = -99999); freeGroomers(); trafficReset(); coins.length = 0;
    ensureChunks(true); resetMountains(); camInit = true; G.intro = 0;
  }
}
function toTitle() { if (MP.on || MP.ws) mpLeave(); SplashSong.play();document.body.classList.remove('counting'); ShopSnow.start(); bankGifts(); setFree(false); hideTip(); leaveCourse(); raceReset(); renderMeta(); document.body.classList.remove('playing'); state = 'title'; show('hud', false); show('title', true); resetWorld(false); updateBestLabels(); }
function pause() { if (state !== 'play') return; window.NisseLyd?.hold(); hideTip(); stickEnd(); keys.tuck = 0; state = 'paused'; show('pause', true); }
function resume() { if (state !== 'paused') return; show('pause', false); state = 'play'; last = performance.now(); }
function switchLevel(id) {
  LV = LEVELS[id] || LEVELS.park; PP = LV.path; if (!LV.theme && !PICK) store.set('sj_level', LV.id);
  skyline.material.map = LV.bd; skyline.material.needsUpdate = true; skyline.scale.setScalar(LV.bdScale);
  cityGlow.material.color.set(LV.glow); sky.material.uniforms.uAur.value = LV.id === 'tirol' || LV.id === 'lofoten' ? 1 : 0;
  document.querySelectorAll('.lvl').forEach(b => b.classList.toggle('on', b.dataset.lv === LV.id));
  $('eyebrowT').textContent = 'Winsen.no presents';
  best.v = store.get(LV.bestKey, 0); updateBestLabels();
  if (GFX) sfxBackdrop(); else skyline.visible = !LV.theme;
}
document.querySelectorAll('.lvl').forEach(b => b.onclick = () => { auInit(); if (state === 'title') calReturnLv = null; if (b.dataset.lv === LV.id) return; switchLevel(b.dataset.lv); if (state === 'title') resetWorld(false); });
function updateNisseLabel() { const n = store.get('sj_nisse', { n: 0 }).n, el = $('nisseT'); el.textContent = 'Nissepakker samlet: ' + n; el.classList.toggle('hidden', !n); }
function updateBestLabels() { updateNisseLabel(); const t = best.v ? `Rekord · ${best.v.toLocaleString('nb-NO')}` : ''; $('bestT').textContent = t; $('bestO').textContent = t; }
updateBestLabels();

function gameOver() {
  track('dist', G.dist | 0, true);
  state = 'over'; P.overT = 0; G.slowT = 1.1; G.slowV = .35; sfx('over'); buzz([60, 40, 120]); G.turboT = 0; G.turbo = 0;
  const sc = Math.floor(G.score);
  track('dist', G.dist | 0, true); bankGifts();
  $('oEye').textContent = G.caught ? 'Snublet to ganger' : 'Rett i snøfonna'; $('oHead').textContent = G.caught ? 'Parkvakta tok deg!' : 'Kjelka velta!';
  setTimeout(() => {
    renderMeta();
    if (state !== 'over') return;
    $('oScore').textContent = sc.toLocaleString('nb-NO'); $('oDist').textContent = Math.floor(G.dist); $('oKO').textContent = G.ko;
    if (sc > best.v) { best.v = sc; store.set(LV.bestKey, sc); $('newbest').classList.remove('hidden'); }
    saveRun(); updateBestLabels(); show('hud', false); show('over', true);
    if (GBOT) setTimeout(() => { if (state === 'over') startGame(false); }, 1200); document.body.classList.remove('playing');
  }, 800);
}

/* ================================================================
   Gameplay
================================================================ */
function tryThrow() {
  if (FREE) { if (P.air && P.airT > .08) freeTrick('spin'); else throwBall(); return; }   // free run: in the air the key spins the sled, on the snow it throws
  if (state !== 'play' || P.throwCd > 0) return;
  if (G.ammo <= 0) { sfx('empty'); P.throwCd = .3; pop('Tom!', wpos(P.lat, P.z - 2, 2), 'small blue'); return; }
  G.ammo--; P.throwCd = .2; P.throwAnim = .28;
  const it = sbPool.find(s => !s.used); if (!it) return;
  it.used = true; it.m.visible = true;
  const vz = P.speed + 34, h0 = 1.25 + P.h;
  // aim assist: pick best target in front
  let best = null, bs = 1e9;
  const consider = (lat, z, latV, spd, aimH, obj) => {
    const dz = P.z - z; if (dz < 2 || dz > 75) return;
    const dl = Math.abs(lat - P.lat); if (dl > 3.2 + dz * .07) return;
    const s = dl * 1.4 + dz * .05; if (s < bs) { bs = s; best = { lat, z, latV, spd, aimH }; }
  };
  for (const r of runners) if (r.active && r.state === 'ride') consider(r.lat, r.z, r.latV, r.spd || P.speed, 1.2, r);
  for (const p of pins) if (p.state === 'stand') consider(p.u, p.z, 0, 0, 1.5);
  for (const c of crates) consider(c.u, c.z, 0, c.vz, .35);
  for (const tr of traps) if (tr.state === 'armed' && runners.some(r => r.active && r.state === 'ride' && r.z > tr.z - 3 && r.z < tr.z + 16 && Math.abs(r.lat - tr.lu) < 3.5)) {
    const pb = bs; bs = 1e9; consider(tr.lu, tr.z, 0, 0, 5.2); if (bs > 1e8) bs = pb; else bs = 0;
  }
  let vl = P.latV * .3, vh = 4;
  if (best) {
    const rel = vz - best.spd, t = clamp((P.z - best.z) / Math.max(8, rel), .08, 2.5);
    const tl = best.lat + best.latV * t;
    vl = clamp((tl - P.lat) / t, -16, 16);
    vh = clamp((best.aimH - h0 + .5 * 12 * t * t) / t, -2, 14);
  }
  snowballs.push({ it, z: P.z - .6, lat: P.lat + .15, h: h0, vz, vl, vh, life: 2.6 });
  sfx('throw');
}

/* ================================================================
   Snowball fight in the race and the free run: sacks of snowballs along the way, sleds ahead to throw at,
   and thieves on snowmobiles who come in from the side. All of it is added while you ride and uses no part of the
   seeded course, so gates, jumps, gifts and obstacles stay exactly where they were.
================================================================ */
const SNOWFIGHT = { start: 3, max: 9, pile: 3, pileFirst: 70, pileEvery: 130, thiefFirst: 170, thiefEvery: 250, throws: 3 };
const fight = { nextPile: 0, nextThief: 0, count: 0, thieves: [], evil: [], pool: null };
function fightReset() {
  G.balls = SNOWFIGHT.start; G.ballCd = 0; G.hitsGiven = 0; G.hitsTaken = 0; G.thievesHit = 0;
  fight.nextPile = SNOWFIGHT.pileFirst; fight.nextThief = CFG.thiefAt || SNOWFIGHT.thiefFirst; fight.count = 0;
  for (const t of fight.thieves) { t.used = false; t.root.visible = false; } fight.thieves.length = 0;
  for (const b of fight.evil) { b.it.used = false; b.it.m.visible = false; } fight.evil.length = 0;
}
function giveBalls(n, at) {
  const got = Math.min(SNOWFIGHT.max, G.balls + n) - G.balls; G.balls += got;
  pop(got ? '+' + got + ' SNØBALLER' : 'SEKKEN ER FULL', at, 'small blue');
}
/* one snowball from here to where the target will be when it gets there */
function ballTo(z, lat, h, tz, tlat, th, T, grav = 12) { return { z, lat, h, vz: (z - tz) / T, vl: (tlat - lat) / T, vh: (th - h + .5 * grav * T * T) / T, life: T + 1.2 }; }
function throwBall() {
  if (!FREE || state !== 'play' || G.ballCd > 0 || (RACE && (RC.count > 0 || RC.done))) return;
  if (G.balls <= 0) { sfx('empty'); G.ballCd = .35; pop('Tom for snøballer!', wpos(P.lat, P.z - 3, 2.2), 'small blue'); return; }
  const it = sbPool.find(q => !q.used); if (!it) return;
  G.balls--; G.ballCd = .32; P.throwAnim = .28;
  let best = null, bs = 1e9;   // aim help: the thief or sled ahead that is easiest to reach
  const consider = (z, lat, v, vl, aimH, behind) => {
    const dz = P.z - z, dl = Math.abs(lat - P.lat); if (dz < behind || dz > 55 || dl > 12 + dz * .1) return;
    const score = Math.hypot(Math.max(0, dz), dl * 1.3); if (score < bs) { bs = score; best = { z, lat, v, vl, aimH }; }
  };
  for (const t of fight.thieves) if (!t.hit && (t.throws < (CFG.throws || SNOWFIGHT.throws) || t.age > 3.2)) consider(t.z, t.u, t.v, t.vu, 1.2, -5);
  if (RACE) for (const r of RC.rivals) if (!r.fin) consider(r.z, r.u, r.v, 0, .8 + r.h, 1.5);
  if (MP.on) mpTargets(consider);
  const h0 = 1.25 + P.h;
  let b;
  if (best) { const T = clamp(Math.hypot(P.z - best.z, best.lat - P.lat) / 30, .22, 1.3); b = ballTo(P.z - .6, P.lat + .15, h0, best.z - best.v * T, best.lat + best.vl * T, best.aimH, T); }
  else b = { z: P.z - .6, lat: P.lat + .15, h: h0, vz: P.speed + 30, vl: P.latV * .3, vh: 3.5, life: 2.2 };
  b.it = it; b.fw = true; it.used = true; it.m.visible = true; snowballs.push(b); sfx('throw'); buzz(6);
  if (MP.on) mpThrow(b);
}
/* did one of your snowballs hit somebody? */
function fightHit(s) {
  for (const t of fight.thieves) if (!t.hit && t.age > 1 && Math.abs(s.z - t.z) < 1.7 && Math.abs(s.lat - t.u) < 1.35 && s.h < 3) { hitThief(t, s); return true; }
  if (MP.on && mpBallMeetsPeer(s)) return true;   // the other rider decides if it counts, and says so
  if (RACE) for (const r of RC.rivals) if (!r.fin && Math.abs(s.z - r.z) < 1.5 && Math.abs(s.lat - r.u) < 1.05 && Math.abs(s.h - (r.h + .8)) < 1.4) {
    r.v *= .68; r.wob = 1.2; G.hitsGiven++; raceBoost(2.5); addTurbo(.08);
    addScore(200, wpos(r.u, r.z, 2.6), 'FULLTREFFER!', 'gold'); say(o => wpos(r.u, r.z, 2.6, o), ['Au!', 'Hei!', 'Ikke gjør det!', 'Brr!'][(Math.random() * 4) | 0], 1.4, r, true);
    fx.burst(wpos(s.lat, s.z, s.h), 24, 4, .7, .5, 1.5); sfx('smash'); buzz(14); return true;
  }
  return false;
}
function makeThief() {
  const root = new THREE.Group(), inner = new THREE.Group(); root.add(inner); root.visible = false; scene.add(root);
  if (window.SNOWMOBILE_PACK) {
    const body = new THREE.Mesh(packedGeo(window.SNOWMOBILE_PACK.sled), vcMat); body.castShadow = body.receiveShadow = true; inner.add(body);
    inner.add(new THREE.Mesh(packedGeo(window.SNOWMOBILE_PACK.sledWin), new THREE.MeshBasicMaterial({ vertexColors: true, color: new THREE.Color().setRGB(3, 2.8, 2.4) })));
  }
  const lamp = new THREE.Sprite(lampGlowMat); lamp.position.set(0, .56, -1.12); lamp.scale.setScalar(1.7); inner.add(lamp);
  const t = { root, inner, used: false, dressed: false };
  return t;
}
function dressThief(t, n) {
  if (t.dressed) return; t.dressed = true;
  heroParts(n % 2 ? 'tyv2' : 'tyv1', true).then(p => {
    const rider = new THREE.Mesh(p.body.geometry, p.body.material); rider.scale.setScalar(1.14); rider.position.set(0, .74 - p.seat * 1.14, .14); rider.castShadow = true; t.inner.add(rider);
  }).catch(e => { t.dressed = false; console.warn('[thieves] no rider', e); });
}
/* models/snowmobile.js (116 KB) is fetched in the background after start and startGame() waits for it, so every player gets every thief.
   If the file cannot be loaded at all the thieves still come, just without the sculpted scooter (the old behaviour when the pack is missing). */
let snowmobileTried = false, snowmobileAsked = null;
function loadSnowmobile() {
  if (snowmobileTried) return Promise.resolve();
  return snowmobileAsked || (snowmobileAsked = loadScript('models/snowmobile.js').catch(e => { console.warn('[thieves] no snowmobile pack', e); }).then(() => { snowmobileTried = true; }));
}
function spawnThief() {
  if (!snowmobileTried) { loadSnowmobile(); return; }   // not reachable after startGame's wait; kept so a thief is never built half-dressed
  if (!fight.pool) fight.pool = [makeThief(), makeThief()];
  const t = fight.pool.find(q => !q.used); if (!t) return;
  const n = fight.count++, side = (n + (RACE_SEED[LV.id] || 0)) % 2 ? 1 : -1;
  dressThief(t, n);
  Object.assign(t, { used: true, side, age: 0, ahead: 24, u: side * (halfW(P.z - 24) + 7), vu: 0, z: P.z - 24, v: P.speed, throws: CFG.throws || SNOWFIGHT.throws, cd: .05, wind: 0, hit: false, spin: 0 });
  t.root.visible = true; fight.thieves.push(t);
  pop(side > 0 ? 'TYV FRA HØYRE!' : 'TYV FRA VENSTRE!', wpos(clamp(P.lat + side * 4, -12, 12), P.z - 13, 3), 'gold'); sfx('reindeer'); buzz([20, 40, 20]);
}
function hitThief(t, s) {
  window.NisseLyd?.cry('latter', .35, .8); t.hit = true; t.spin = 0; t.wind = 0; G.thievesHit++; raceBoost(5); addTurbo(.2);
  addScore(500, wpos(t.u, t.z, 2.8), 'TYVEN TRUFFET!', 'gold'); giveBalls(2, wpos(P.lat, P.z - 4, 2.2));
  say(o => wpos(t.u, t.z, 2.6, o), ['Uff! Stikk av!', 'Sekken min!', 'Au da!'][(Math.random() * 3) | 0], 1.6, t, true);
  fx.burst(wpos(s.lat, s.z, s.h), 34, 5, .9, .6, 2); fx.burst(wpos(t.u, t.z, 1.2), 16, 3, .6, .35, 2, [3, 2.2, .8]); sfx('smash'); G.shake = Math.max(G.shake, .12); buzz(18);
}
function thiefThrows(t) {
  const it = sbPool.find(q => !q.used); if (!it) return;
  const T = .8, aim = P.lat + P.latV * T * .6 + rand(-.7, .7);   // aims where you are heading: change course and it misses
  const b = ballTo(t.z, t.u - t.side * .3, 1.7, P.z - P.speed * T, aim, .8, T);
  b.it = it; it.used = true; it.m.visible = true; fight.evil.push(b); sfx('throw');
}
function updateFight(dt) {
  if (!FREE || PICK) { if (fight.thieves.length || fight.evil.length) fightReset(); return; }
  if (state !== 'play') return;
  if (!window.SNOWMOBILE_PACK) loadSnowmobile();
  G.ballCd = Math.max(0, (G.ballCd || 0) - dt);
  const d = -P.z, going = !RACE || (RC.count <= 0 && !RC.done), end = RACE ? RACE_LEN - 40 : 1e9;
  // sacks of snowballs, just beside the fast line
  if (d + 70 > fight.nextPile && fight.nextPile < end) {
    let at = fight.nextPile; while (nearJump(at, 26, 60) || nearHeng(at)) at += 14;
    const k = Math.round((fight.nextPile - SNOWFIGHT.pileFirst) / SNOWFIGHT.pileEvery), u = clamp(freeLine(-at) + (k % 2 ? 2.6 : -2.6), -halfW(-at) + 1.5, halfW(-at) - 1.5);
    if (at < end) spawnPickup('ammo', u, -at);
    fight.nextPile += SNOWFIGHT.pileEvery;
  }
  if (going && d > fight.nextThief) { if (d < end - 120) spawnThief(); fight.nextThief += CFG.thiefEvery || SNOWFIGHT.thiefEvery; }
  for (let i = fight.thieves.length - 1; i >= 0; i--) {
    const t = fight.thieves[i]; t.age += dt;
    const leaving = t.hit || t.age > 9 || (t.throws <= 0 && t.cd < .7) || (RACE && (RC.done || d > end));
    const prevU = t.u, prevZ = t.z;
    if (t.hit) { t.spin += dt; t.ahead = damp(t.ahead, -16, 1.1, dt); t.u += t.side * dt * (1.5 + t.spin * 4); }
    else {
      t.ahead = damp(t.ahead, leaving ? -18 : 10, leaving ? 1 : 1.3, dt);   // comes in a little ahead of you, where you can see him
      const hw = halfW(t.z), goal = leaving ? t.side * (hw + 16) : clamp(P.lat + t.side * 6.2, -hw + 1.2, hw - 1.2);
      t.u = damp(t.u, goal, leaving ? .9 : t.age < 1.5 ? 1.7 : 2.4, dt);
    }
    t.z = P.z - t.ahead; t.vu = (t.u - prevU) / Math.max(dt, 1e-4); t.v = (prevZ - t.z) / Math.max(dt, 1e-4);
    placeOnPath(t.root, t.u, t.z, .03, clamp(-Math.atan2(t.vu, Math.max(10, P.speed)), -.7, .7) + (t.hit ? t.spin * 9 * t.side : 0));
    t.inner.rotation.z = clamp(-t.vu * .035, -.28, .28); t.inner.position.y = Math.abs(Math.sin(G.T * 23 + i)) * .025;
    if (Math.random() < dt * 30) { wpos(t.u, t.z + 1.2, .25, _a); fx.emit(_a.x, _a.y, _a.z, rand(-1.2, 1.2), rand(1, 3), rand(2, 5), rand(.3, .6), rand(.14, .3), .85); }
    // throwing: a shout and a short wind-up first, so you have time to swerve. Never while you are jumping or have just been hit
    const calm = P.air || P.hj || P.inv > 0 || nearJump(d, 18, 40);
    if (!leaving && t.age > .95 && t.throws > 0) {
      if (t.wind > 0) { t.wind -= dt; if (t.wind <= 0) { thiefThrows(t); t.throws--; t.cd = 1.7; } }
      else if ((t.cd -= dt) <= 0 && !calm) { t.wind = .42; if (isTouch) pop(t.side > 0 ? 'PASS DEG ▶' : '◀ PASS DEG', wpos(t.u, t.z, 3), 'gold'); say(o => wpos(t.u, t.z, 2.7, o), ['Ta den!', 'Pass deg!', 'Her kommer den!'][(Math.random() * 3) | 0], .9, t, true); }
    } else if (t.cd > 0) t.cd -= dt;
    t.inner.rotation.x = damp(t.inner.rotation.x, t.wind > 0 ? .09 : 0, 12, dt);
    if (t.ahead < -12 || Math.abs(t.u) > halfW(t.z) + 11) { t.used = false; t.root.visible = false; fight.thieves.splice(i, 1); }
  }
  for (let i = fight.evil.length - 1; i >= 0; i--) {
    const b = fight.evil[i]; b.z -= b.vz * dt; b.lat += b.vl * dt; b.vh -= 12 * dt; b.h += b.vh * dt; b.life -= dt;
    const kill = () => { b.it.used = false; b.it.m.visible = false; fight.evil.splice(i, 1); };
    if (Math.abs(b.z - P.z) < 1.1 && Math.abs(b.lat - P.lat) < .85 && Math.abs(b.h - (P.h + .85)) < 1.1 && P.inv <= 0) {
      G.hitsTaken++; P.speed *= .78; P.wipe = .6; RC.boost = 0; G.chain = 0; G.shake = Math.max(G.shake, .4); sfx('crash'); buzz([30, 30, 50]);
      pop('TRUFFET! DU MISTER FART', wpos(P.lat, P.z - 4, 2.4), 'small'); fx.burst(wpos(P.lat, P.z - .3, 1.2), 40, 5, .8, .6, 2); kill(); continue;
    }
    if (b.h <= 0 || b.life <= 0) { if (b.h <= 0) fx.burst(wpos(b.lat, b.z, .1), 12, 2.2, .45, .4, 1.2); kill(); continue; }
    wpos(b.lat, b.z, b.h, b.it.m.position);
  }
}

/* ---- free run: tricks in the air and gates on the snow ---- */
const LOF_PULL = { out: .3, max: 6, wall: 7 };   // out/max: how hard a turn throws you outward (was .42 and 9: too hard to steer at speed; full steering is 13)
const SPEEDY = { tuck: 5, freeTurn: 3, turnCost: .45,
  boost: 10, boostMin: .3, boostSec: 3.5,                         // you choose when: a full meter lasts 3.5 s
  draft: 6, draftFill: .13, draftNear: 1.6, draftFar: 20, draftSide: 1.9 };   // slipstream: close behind another sled
function fireBoost() {
  if (!FREE || state !== 'play' || (RACE && (RC.count > 0 || RC.done)) || P.boostT > 0) return;
  if (G.turbo < SPEEDY.boostMin) { pop('BOOSTEN ER IKKE KLAR', wpos(P.lat, P.z - 4, 2.4), 'small'); return; }
  P.boostT = P.boostDur = G.turbo * SPEEDY.boostSec; P.boostFrom = G.turbo; P.speed += 3.5; G.shake = Math.max(G.shake, .3); sfx('wave'); sfx('boost'); window.NisseLyd?.cry('woho', .15, .4); buzz([20, 30, 30]);
  fx.burst(wpos(P.lat, P.z + .6, .4), 30, 5, .7, .45, 2, [3.2, 2, .6]); pop('BOOST!', wpos(P.lat, P.z - 5, 2.4), 'gold');
}
function updateDraft(dt) {   // close behind a rival you are out of the wind
  let in_ = false;
  if (RC.count <= 0 && !RC.done && !P.air) for (const r of RC.rivals) { const gap = P.z - r.z; if (gap > SPEEDY.draftNear && gap < SPEEDY.draftFar && Math.abs(r.u - P.lat) < SPEEDY.draftSide && r.h < 1) in_ = true; }
  if (RC.count <= 0 && !RC.done && !P.air) for (const v of traffic) { const gap = P.z - v.z - v.hl; if (v.dir < 0 && gap > SPEEDY.draftNear && gap < SPEEDY.draftFar && Math.abs(v.u - P.lat) < SPEEDY.draftSide + v.hw - .8) in_ = true; }
  RC.draft = in_ ? Math.min(2, (RC.draft || 0) + dt) : Math.max(0, (RC.draft || 0) - dt * 2.5);
  const on = in_ && RC.draft > .35;
  if (on) {
    addTurbo(SPEEDY.draftFill * dt);
    for (let k = 0; k < 2; k++) if (Math.random() < dt * 24) { wpos(P.lat + rand(-1.3, 1.3), P.z - rand(1, 5), rand(.3, 1.8), _a); fx.emit(_a.x, _a.y, _a.z, 0, 0, P.speed * .25, .22, .07, .7, 2, 2.6, 3.2); }
    if (!RC.drafting) pop('DRAGSUG!', wpos(P.lat, P.z - 5, 2.2), 'blue');
  }
  RC.drafting = on;
  $('draftTag').classList.toggle('on', on);
}
const TRICK_T = .5;   // one turn takes this long; land before it is round and you tumble
function freeTrick(kind) {
  if (state !== 'play' || (RACE && RC.count > 0) || !P.air || P.fr[kind] >= 0) return;
  if (P.airT < .04) return;
  P.fr[kind] = P.airT; if (kind === 'spin') P.fr.dir = P.latV < 0 ? -1 : 1; buzz(8); window.NisseLyd?.cry('woho');
}
const fmtLen = m => m.toFixed(1).replace('.', ',') + ' m';
const hoppLen = from => Math.round((from - P.z) * 2) / 2;   // measured to the nearest half metre, as on a real jumping hill
function updateJumpMeter() {
  const el = $('jumpLen'), on = !!P.hj && P.air && state === 'play';
  el.classList.toggle('hidden', !on); if (on) el.textContent = fmtLen(hoppLen(P.hj.z));
}
function hoppLanded() {
  const m = hoppLen(P.hj.z), final = P.hj.final; P.hj = null; $('jumpLen').classList.add('hidden');
  if (m < 8 || !RACE) return;
  addScore(Math.round(m * 12), wpos(P.lat, P.z - 5, 3.4), fmtLen(m).toUpperCase(), 'gold'); raceBoost(clamp((m - 24) / 7, 0, 4)); G.longest = Math.max(G.longest || 0, m);
  if (!final) return;
  const old = store.get('sj_hopp_len', 0), record = m > old; if (record) store.set('sj_hopp_len', m);
  G.finalJump = { m, record, best: Math.max(m, old) };
  banner(fmtLen(m), record ? 'Ny hopprekord!' : 'Sluttspranget'); window.NisseLyd?.cry('jippi', .2); sfx('wave'); buzz([30, 40, 60]);
  for (const sd of [-1, 1]) fx.burst(wpos(sd * (halfW(P.z) + 1), P.z - 8, 3), 50, 7, 1.1, .8, 3, sd < 0 ? [3, 1.2, .6] : [1, 1.8, 3.2]);
}
function landTricks() {
  const f = P.fr, started = [f.spin, f.flip].filter(t => t >= 0), ramp = P.frRamp;
  P.frRamp = false; if (!started.length) return;
  const ok = started.every(t => (P.airT - t) / TRICK_T >= .8);
  const word = started.length > 1 ? '360-SALTO!' : f.spin >= 0 ? '360!' : 'SALTO!';
  f.spin = f.flip = -1; pInner.rotation.set(0, 0, 0); pInner.position.set(0, 0, 0);
  if (!ok) { P.wipe = .7; P.speed *= .65; G.chain = 0; G.shake = .3; buzz(60); pop('FOR SENT!', wpos(P.lat, P.z - 3, 2.2), 'small'); sfx('crash'); RC.boost = 0; return; }
  if (started.length > 1) window.NisseLyd?.cry('jippi', .12); else window.NisseLyd?.cry('latter', .3, .7);
  addScore((started.length > 1 ? 700 : 250) * (ramp ? 2 : 1), wpos(P.lat, P.z - 3, 2.5), word, 'gold'); addTurbo(started.length > 1 ? .5 : .3); G.tricks = (G.tricks || 0) + 1;
  raceBoost(started.length > 1 ? 7 : 4);
}
const MISS_T = .85;   // seconds the sled shows that you missed a gate. Only to look at: no blinking (that means you crashed), and you steer as usual
function updateGates() {
  if (!FREE || state !== 'play' || (RACE && RC.done)) return;
  { const st = stretchAt(-P.z + 4); if (st.id !== G.stretch) { G.stretch = st.id; if (st.name && !(RACE && -P.z > RACE_LEN - 60)) banner(st.name, ''); } }
  for (const c of nearbyChunks(P.z)) for (const g of c.gates) {
    if (g.done || P.z > g.z) continue;
    g.done = true;
    if (g.z - P.z > 4) continue;                                  // it was already behind you when it appeared
    if (Math.abs(P.lat - g.u) < g.w / 2 + (tsMode() ? .6 : .15)) {   // on the Trollstigen road a pole brushed counts as through
      G.gateRun++; G.gates++; raceBoost(4); addTurbo(.1);
      addScore(60 * Math.min(10, G.gateRun), wpos(P.lat, P.z - 4, 2.6), G.gateRun > 1 ? 'PORT ×' + G.gateRun : 'PORT!', 'blue');
      fx.burst(wpos(g.u, g.z, 1), 18, 3.5, .5, .4, 1.2, [1.4, 2.4, 3]); sfx('port');
    } else if (RACE) {                                            // missing a gate drops you back: the boost is gone and the sled brakes hard
      G.gateRun = 0; G.chain = 0; G.misses = (G.misses || 0) + 1; RC.boost = 0; P.speed *= .72; G.shake = Math.max(G.shake, .3); sfx('slip'); sfx('bom'); buzz([40, 30, 40]);
      fx.burst(wpos(P.lat, P.z + .5, .2), 12, 4, .5, .34, 2);
      P.missT = MISS_T; P.missSide = Math.sign(g.u - P.lat) || 1; if (!calmMotion()) P.wipe = .85;   // it shows on the sled: a wobble, a skid and a nose dip
      pop('BOM! DU SAKKER AKTERUT', wpos(P.lat, P.z - 4, 2.4), 'small');
    } else if (G.gateRun) { G.gateRun = 0; pop('BOM PÅ PORTEN', wpos(P.lat, P.z - 4, 2.4), 'small'); }
  }
}
/* ---- race: three computer sleds on the open line. Gates and tricks give you speed; a tumble takes it away. ---- */
const RC = { count: 0, t: 0, boost: 0, done: false, shown: 0, hud: 0, rivals: null };
// flerspiller (85-multiplayer.js). Ligger her fordi raceReset og updateRace leser den.
const MP = { on: false, ws: null, code: '', course: '', quick: false, phase: '', you: -1, host: -1, players: [], peers: new Map(), balls: [], ai: null,
  off: 0, rtt: 1e9, goAt: 0, fin: 0, res: null, sendAt: 0, immune: 0, lost: false, deadline: 0, ready: false };
const RIVALS = [   // bonus = how fast they are on a flat stretch, compared with a rider who gets no boost
  { name: 'Blå Birger', model: 'thief1', bonus: 1.2, off: -2.6, x: -2.3, z: -3.5 },
  { name: 'Røde Rolf', model: 'thief2', bonus: 2.8, off: 2.6, x: 2.3, z: -5 },
  { name: 'Nissen', model: 'nisse', bonus: 4.2, off: 0, x: .7, z: -8.5 },
];
// over the line: everyone brakes, skids round and stops in a curve with their faces to you
const FINISH = { stop: 24, flat: 34, turn: 2.45, rivalTurn: 2.7, hold: 2.3, slots: [{ u: -1.9, d: 2.2 }, { u: 1.9, d: 2.7 }, { u: -3.5, d: 5 }, { u: 3.5, d: 5.5 }, { u: 0, d: 7.4 }] };
let fin = null;
const finEase = k => { const t = clamp((k - .1) / .82, 0, 1); return t * t * (3 - 2 * t); };
function finishStart() {
  const D = Math.max(12, P.z + RACE_LEN + FINISH.stop), v0 = Math.max(12, P.speed);
  fin = { t: 0, k: 0, v0, T: 2 * D / v0, side: P.lat > 0 ? 1 : -1, stopped: false };   // the same braking all the way, ending exactly at the spot
  P.boostT = 0; P.braking = false; P.duck = 0; P.jumpBuf = 0; P.trick = 0; G.turbo = 0; G.turboT = 0; G.shake = Math.max(G.shake, .12);
  if (RC.ghostObj) RC.ghostObj.visible = false;
  document.body.classList.add('finished'); buzz(25); sfx('skrens');
}
function finishSlide(dt) {
  fin.t += dt; fin.k = Math.min(1, fin.t / fin.T);
  P.speed = fin.k < 1 ? Math.max(.6, fin.v0 * (1 - fin.k)) : 0;
  if (-P.z >= RACE_LEN + FINISH.stop) P.speed = 0;
  if (P.speed > 3 && !P.air) {   // a wall of snow thrown ahead of the skidding sled, away from the faces
    for (let i = 0, n = calmMotion() ? 1 : Math.round(1 + 2.5 * Math.sin(Math.PI * finEase(fin.k))); i < n; i++) {
      wpos(P.lat + rand(-1, 1), P.z - rand(.5, 1.5), .08, _a);
      fx.emit(_a.x, _a.y, _a.z, rand(-1.8, 1.8) + fin.side * 1.2, rand(1.2, 4.2) * Math.min(1, P.speed / 14), -P.speed * rand(.9, 1.2), rand(.25, .5), rand(.09, .21), .65);
    }
  }
  if (!fin.stopped && P.speed === 0) { fin.stopped = true; fin.at = G.T; window.NisseLyd?.cry(raceStandings().findIndex(a => a.me) < 3 ? 'jippi' : 'latter', .15); wpos(P.lat, P.z - 1, .15, _a); fx.burst(_a, 24, 3.2, .6, .5, 1.5); window.NisseLyd?.stop(); }
}
function raceBoost(v) { if (RACE && !RC.done) RC.boost = Math.min(10, RC.boost + v); }
function raceTarget(target) {
  if (RC.count > 0) { P.speed = 0; return 0; }
  return RC.done ? target * .35 : target + RC.boost;
}
function wearHero(group, p, mat) {   // swap a figure for a character model (light version), keeping the group
  if (group.userData.worn) group.remove(group.userData.worn);
  const wrap = new THREE.Group();
  for (const src of [p.sled, p.body]) { const m = new THREE.Mesh(src.geometry, mat || src.material); m.castShadow = !mat; m.receiveShadow = !mat; wrap.add(m); }
  for (const c of group.children) c.visible = false;
  wrap.scale.setScalar(1.06); group.add(wrap); group.userData.worn = wrap;
}
function dressRivals() {
  if (!HERO.on) return;
  const others = heroList().map(h => h.id).filter(id => id !== HERO.id);
  if (RC.rivals) others.slice(0, 2).forEach((id, i) => {
    const r = RC.rivals[i]; if (!r) return; r.name = heroName(id);
    if (r.wears === id) return; r.wears = id;
    heroParts(id, true).then(p => { if (r.wears === id) wearHero(r.inner, p); }).catch(e => { r.wears = null; console.warn('[hero] rival', id, e); });
  });
  const g = RC.ghostObj;                                              // the ghost of your best run looks like you
  if (g && g.userData.wears !== HERO.id) { const id = HERO.id; g.userData.wears = id; heroParts(id, true).then(p => { if (g.userData.wears === id) wearHero(g, p, g.userData.mat); }).catch(() => { g.userData.wears = null; }); }
}
const THIEF_MODELS = ['tyv1', 'tyv2', 'tyv1'];
function dressThieves() {
  runners.forEach((r, i) => heroParts(THIEF_MODELS[i], true).then(p => {
    if (r.worn) return; r.worn = true;
    const sled = new THREE.Mesh(p.sled.geometry, p.sled.material); sled.scale.setScalar(1.18);
    for (const c of r.inner.children) if (c !== r.person.root) c.visible = false;   // the hand-built sled
    r.inner.add(sled);
    // the rider goes inside person.root, so a knocked-out thief still flies off the sled. Lined up with the new sled's seat.
    const pr = r.person.root, body = new THREE.Mesh(p.body.geometry, p.body.material), k = 1.18 / pr.scale.x;
    for (const c of pr.children) c.visible = false;
    body.scale.setScalar(k); body.position.copy(pr.position).multiplyScalar(-1 / pr.scale.x);
    sled.castShadow = body.castShadow = true; sled.receiveShadow = body.receiveShadow = true; pr.add(body);
    r.hat.scale.setScalar(0);                                                     // the new thieves keep their caps on
  }).catch(e => console.warn('[thieves] keeping the old figure', e)));
}
function makeRivals() {
  return RIVALS.map(def => {
    const root = new THREE.Group(), inner = new THREE.Group(); root.add(inner); scene.add(root);
    inner.add(makeSled({ len: 1.7, wid: .72, runner: 0x2a2d33, wood: 0x7d5532, slats: 6 }));
    const person = makePerson({ model: def.model, pose: 'sit', w: 1.15, face: true, coat: 0x4a3a30, hat: 0x7a2a26, pants: 0x34302c, scale: 1 });
    person.root.position.set(0, .36, .08); inner.add(person.root);
    const blob = new THREE.Mesh(blobGeo, blobMat); blob.scale.set(1.5, 1, 2.4); scene.add(blob);
    setShadow(root);
    return { def, root, inner, person, blob, trail: new Trail([-.36, .36], .06, 90) };
  });
}
/* the ghost: your best run on this hill, replayed as a see-through sled. One sample every tenth of a second. */
const courseId = () => CFG.n ? '_dag' + CFG.n : RACE_LEN + '_' + LV.id;
const GHOST_DT = .1, ghostKey = () => 'sj_ghost' + courseId(), timeKey = () => 'sj_race' + courseId();
/* ---- rangering og andres spøkelser (server/worker.js). Tom LB.url = helt av. Alt feiler stille: spillet virker like fint uten nett. ---- */
const LB = { url: 'https://snoballjakten-lb.jorgen-wins1982.workers.dev', pid: null, ticket: null, run: null, sending: false, timeout: 7000 };
const lbOn = () => !!LB.url;
function lbPid() {
  if (!LB.pid) {
    LB.pid = store.get('sj_pid', null);
    if (!/^[0-9a-f]{32}$/.test(LB.pid || '')) { LB.pid = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''); store.set('sj_pid', LB.pid); }
  }
  return LB.pid;
}
async function lbFetch(path, body) {
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), LB.timeout);
  try {
    const r = await fetch(LB.url + path, body ? { method: 'POST', body: JSON.stringify(body), signal: ctl.signal } : { signal: ctl.signal });
    const j = await r.json().catch(() => null); if (!r.ok || !j) throw new Error((j && j.error) || r.status); return j;
  } finally { clearTimeout(to); }
}
const lbRecOk = r => Array.isArray(r) && r.length > 6 && r.length % 3 === 0 && r.length < 20000 && r.every(Number.isFinite);
function lbStart() {                  // ved hver start: hent billett, og spøkelset til den du valgte å kjøre mot
  LB.ticket = null; LB.run = null; if ($('lb')) show('lb', false);
  if (!lbOn() || !RACE) return;
  const course = courseId();
  lbFetch(`/api/start?course=${encodeURIComponent(course)}&pid=${lbPid()}`).then(j => { if (courseId() === course && j && j.ticket) LB.ticket = { course, v: j.ticket }; }).catch(() => {});
  const rank = MP.on ? 0 : store.get('sj_rival' + course, 0) | 0; if (!rank) return;   // i flerspiller er motstanderne ekte
  lbFetch(`/api/ghost?course=${encodeURIComponent(course)}&rank=${rank}`).then(g => {
    if (courseId() !== course || RC.t > 2 || !g || !lbLegal(g.rec)) return;
    RC.ghost = g.rec; RC.ghostName = String(g.name || 'rival').slice(0, 16); RC.gi = 0;
    $('raceDelta').textContent = 'Mot ' + RC.ghostName + ' · ' + fmtTime(g.t / 1000);
  }).catch(() => {});
}
const lbLegal = lbRecOk;
function lbAfterRun(t, rec) {         // kalles i mål med tid (ms) og spor
  if (!lbOn() || !LB.ticket || LB.ticket.course !== courseId()) { LB.run = null; return; }
  LB.run = { course: courseId(), t, rec, ticket: LB.ticket.v };
  const better = t < store.get('sj_lbsent' + LB.run.course, 1e9);
  show('lb', true); $('lbHead').textContent = 'Rangering' + (CFG.n ? ` · luke ${CFG.n}` : ''); $('lbNote').textContent = '';
  if (better && !store.get('sj_name', '')) { show('lbName', true); $('lbIn').value = ''; return; }
  show('lbName', false); if (better) lbSend(); else lbShow();
}
async function lbSend() {
  const run = LB.run; if (!run || LB.sending) return; LB.sending = true;
  try {
    const res = await lbFetch('/api/submit', { ticket: run.ticket, name: store.get('sj_name', ''), t: run.t, rec: run.rec });
    store.set('sj_lbsent' + run.course, run.t);
    LB.msg = res && res.improved ? `Ny plass: nr. ${res.rank}` : '';
  } catch (e) { LB.msg = 'Fikk ikke lagret tiden akkurat nå.'; }
  LB.sending = false; lbShow();
}
async function lbShow() {
  const course = courseId(), list = $('lbList'); list.textContent = '';
  try {
    const d = await lbFetch(`/api/top?course=${encodeURIComponent(course)}&limit=5&pid=${lbPid()}`);
    if (courseId() !== course) return;
    const sel = store.get('sj_rival' + course, 0) | 0, row = (rank, name, t, me) => {
      const li = document.createElement('li'), b = document.createElement('b'), n = document.createElement('span'), tm = document.createElement('span');
      b.textContent = rank; n.textContent = name; tm.textContent = fmtTime(t / 1000); tm.style.flex = '0 0 auto';
      if (me) li.className = 'me'; if (sel === rank) li.classList.add('rv');
      li.append(b, n, tm);
      li.onclick = () => { const on = store.get('sj_rival' + course, 0) | 0; store.set('sj_rival' + course, on === rank ? 0 : rank); lbShow(); };
      return li;
    };
    for (const e of d.top) list.append(row(e.rank, e.name, e.t, e.me));
    if (d.mine && d.mine.rank > d.top.length) { const s = document.createElement('li'); s.className = 'sep'; s.textContent = '···'; list.append(s); list.append(row(d.mine.rank, store.get('sj_name', 'Deg'), d.mine.t, true)); }
    if (!d.top.length) list.textContent = 'Ingen tider ennå. Sett den første!';
    $('lbNote').textContent = [LB.msg, d.top.length ? 'Trykk på en tid for å kjøre mot spøkelset.' : ''].filter(Boolean).join(' · ');
  } catch (e) { LB.err = String(e && e.stack || e).slice(0, 300); $('lbNote').textContent = LB.msg || 'Rangeringen er ikke tilgjengelig akkurat nå.'; }
  LB.msg = '';
}
if ($('lbName')) {
  $('lbIn').addEventListener('keydown', e => e.stopPropagation()); $('lbIn').addEventListener('keyup', e => e.stopPropagation());
  $('lbName').addEventListener('submit', e => { e.preventDefault(); const n = [...$('lbIn').value.replace(/[<>&"'`\\\u0000-\u001f]/g, '').trim()].slice(0, 16).join(''); if (!n) return; store.set('sj_name', n); show('lbName', false); lbSend(); });
}
function makeGhost() {
  const root = new THREE.Group(); scene.add(root);
  root.add(makeSled({ len: 1.55, wid: .66 }));
  const person = makePerson({ model: 'thief0', pose: 'sit', w: 1, face: false, coat: 0x4a3a30, hat: 0x7a2a26, pants: 0x34302c, scale: .9 });
  person.root.position.set(0, .36, .1); root.add(person.root);
  const mat = new THREE.MeshBasicMaterial({ color: 0x9fe0ff, transparent: true, opacity: .34, depthWrite: false });
  root.traverse(m => { if (m.isMesh) { m.material = mat; m.castShadow = false; } });
  root.visible = false; root.userData.mat = mat; return root;
}
function ghostAt(g, t) {                       // position at time t; null when the ghost is done
  const i = Math.floor(t / GHOST_DT), n = g.length / 3;
  if (i >= n - 1) return null;
  const k = t / GHOST_DT - i, v = j => (g[i * 3 + j] + (g[i * 3 + 3 + j] - g[i * 3 + j]) * k) / 100;
  return { u: v(0), z: v(1), h: v(2) };
}
function ghostTimeAt(g, z) {                   // when the ghost passed z
  const n = g.length / 3; let lo = RC.gi || 0;
  while (lo > 0 && g[lo * 3 + 1] / 100 < z) lo--;
  while (lo < n - 1 && g[lo * 3 + 4] / 100 > z) lo++;
  RC.gi = lo; if (lo >= n - 1) return null;
  const a = g[lo * 3 + 1] / 100, b = g[lo * 3 + 4] / 100;
  return (lo + clamp((a - z) / Math.max(.01, a - b), 0, 1)) * GHOST_DT;
}
function raceReset() {
  if (RACE && !RC.rivals) RC.rivals = makeRivals();
  if (RACE && !RC.ghostObj) RC.ghostObj = makeGhost();
  if (RACE) dressRivals();
  RC.ghost = RACE ? store.get(ghostKey(), null) : null; RC.ghostName = 'din beste'; RC.rec = []; RC.gi = 0; lbStart();
  if (RC.ghostObj) RC.ghostObj.visible = false;
  $('raceTime').textContent = '0:00.0'; $('raceDelta').textContent = RC.ghost ? 'Beste: ' + fmtTime(store.get(timeKey(), 0)) : 'Sett en tid!'; $('raceDelta').className = '';
  Object.assign(RC, { count: RACE ? 3.2 : 0, t: 0, fin: 0, boost: 0, done: false, shown: 0, hud: 0 });
  window.NisseLyd?.newRun();
  show('raceEnd', false); $('raceCount').style.display = 'none'; fin = null; G.finK = 0; document.body.classList.remove('finished');
  for (const r of RC.rivals || []) if (r.inner) r.inner.rotation.y = 0;
  if (!RACE && RC.ghostObj) RC.ghostObj.visible = false;
  if (!RC.rivals) return;
  RC.rivals.forEach((r, i) => {
    Object.assign(r, { z: r.def.z, u: r.def.x, v: 0, h: 0, vh: 0, fly: false, g: 0, push: 0, ph: Math.random() * 6, trip: 9 + Math.random() * 14, fin: 0 });
    r.root.visible = r.blob.visible = RACE; r.trail.reset();
    if (RACE) { placeOnPath(r.root, r.u, r.z, 0); wpos(r.u, r.z, .04, r.blob.position); }
  });
  if (MP.on) mpOnReset();   // flerspiller, til slutt: de datastyrte er nullstilt og kan settes til side. Egen startplass, vent på felles start.
}
const fmtClock = t => { const m = Math.floor(t / 60); return m + ':' + (t - m * 60).toFixed(1).padStart(4, '0'); };
const posHtml = (p, n) => p + '. plass <small>/ ' + n + '</small>';
const fmtTime = t => t.toFixed(1).replace('.', ',') + ' s';
function raceStandings() {
  const me = { name: 'Du', me: true, z: P.z, fin: (MP.on ? MP.fin : RC.fin) || 0 };   // flerspiller: tid fra felles start
  return [me, ...RC.rivals.map(r => ({ name: r.name || r.def.name, z: r.z, fin: r.fin, v: r.v })), ...(MP.on ? mpRows() : [])]
    .sort((a, b) => a.fin && b.fin ? a.fin - b.fin : a.fin ? -1 : b.fin ? 1 : a.z - b.z);
}
/* how high a kicker lifts you at this spot: its straight top, and the banked snow along the sides of the big ones */
function rampLift(ramp, u, z) {
  const t = ((ramp.z + ramp.L / 2) - z) / ramp.L; if (t < 0 || t > 1) return 0;
  const out = Math.abs(u - ramp.u) - ramp.w / 2; if (out <= 0) return ramp.H * t;
  return ramp.big || ramp.soft ? ramp.H * t * clamp(1 - out / (1.4 * t + .3), 0, 1) : 0;
}
const sledLift = name => name === 'Nissen' ? .08 : .035;   // the runners rest on top of the snow, not down in it
function updateRace(dt) {
  updateJumpMeter();
  if (!RACE || state !== 'play') return;
  if (MP.on) mpRace(dt);   // før nedtellingen: den styres av serverens klokke
  const el = $('raceCount');
  if (RC.count > 0) {
    document.body.classList.add('counting'); RC.count -= dt;
    if (MP.on && !MP.goAt) { mpWaitShow(el); return; }
    const n = Math.ceil(RC.count - .2);
    if (n !== RC.shown) { RC.shown = n; el.innerHTML = (n > 0 ? n : 'KJØR!') + `<small>${isTouch ? 'Venstre tommel styrer<br>FART · BOOST · kast snøball' : '↓ fart · X boost<br>ligg bak en kjelke for dragsug'}</small>`; el.style.display = 'block'; sfx(n > 0 ? 'tell' : 'kjor'); buzz(10); }
    if (RC.count > 0) return;
    setTimeout(() => { el.style.display = 'none'; document.body.classList.remove('counting'); }, 700);
  }
  RC.t += dt; RC.boost = Math.max(0, RC.boost - RC.boost * .35 * dt);
  if (!RC.done) while (RC.rec.length / 3 <= RC.t / GHOST_DT) RC.rec.push(Math.round(P.lat * 100), Math.round(P.z * 100), Math.round(P.h * 100));
  if (RC.ghost) {
    const a = ghostAt(RC.ghost, RC.t); RC.ghostObj.visible = !!a && Math.abs(a.z - P.z) < 90;
    if (a) placeOnPath(RC.ghostObj, a.u, a.z, a.h + .02);
  }
  if (!RC.done) {
    $('raceTime').textContent = fmtClock(RC.t);
    const tg = RC.ghost && -P.z > 25 ? ghostTimeAt(RC.ghost, P.z) : null;
    if (tg !== null) { const d = RC.t - tg, el2 = $('raceDelta'); el2.textContent = (d <= 0 ? '−' : '+') + Math.abs(d).toFixed(2) + ' s'; el2.title = 'Mot ' + (RC.ghostName || 'din beste'); el2.className = d <= 0 ? 'good' : 'bad'; }
  }
  for (const r of RC.rivals) {
    const lead = P.z - r.z;                                        // metres ahead of you
    let want = PHYS.speedAt(Math.max(0, -r.z), 0, LV) + r.def.bonus + CFG.ai + Math.sin(RC.t * .5 + r.ph) * 1.4 + clamp(-lead * .03, -1.5, 1.5) + (onFace(-r.z) ? HENG.speed : 0);   // a little elastic, so it stays a race
    const slot = r.fin ? FINISH.slots[RC.rivals.indexOf(r) % FINISH.slots.length] : null, rem = slot ? RACE_LEN + FINISH.stop + slot.d + r.z : 0;   // metres to the place where this one stops
    r.v = damp(r.v, want, PHYS.accel, dt);
    if (slot) r.v = rem > .12 ? Math.min(r.v, Math.sqrt(2 * 11 * rem) + .5) : 0;
    if ((r.trip -= dt) <= 0) { r.trip = 12 + Math.random() * 16; if (!r.fin) { r.v *= .68; r.wob = 1; if (Math.abs(lead) < 45) say(o => wpos(r.u, r.z, 2.6, o), 'Oi sann!', 1.4, r); } }
    const zPrev = r.z; r.z -= r.v * dt;
    if (!r.fin && r.z <= -RACE_LEN) r.fin = RC.t - (-RACE_LEN - r.z) / Math.max(1, r.v);
    if (slot) r.z = Math.max(r.z, -(RACE_LEN + FINISH.stop + slot.d));
    const k = clamp(-r.z / 60, 0, 1); let goal = lerp(r.def.x, freeLine(r.z - 4) + r.def.off * (lofMode() && lofHalf(-r.z) < 9 ? .55 : 1) + Math.sin(RC.t * .9 + r.ph) * .7, k);
    for (const c of nearbyChunks(r.z)) for (const ramp of c.ramps) if ((ramp.big || ramp.soft) && r.z > ramp.z - ramp.L / 2 && r.z < ramp.z + ramp.L / 2 + 32) goal = ramp.u + clamp(r.def.off * .45, -2.2, 2.2);   // line up for the big kickers
    if (slot) { goal = slot.u; r.push = 0; }
    for (const g of groomers) if (g.free && r.z - g.z > -3 && r.z - g.z < 30 && Math.abs(goal - g.u) < 3) goal = g.u + (g.u > 0 ? -3.2 : 3.2);   // they swing round the piste basher
    for (const v of traffic) if (r.z - v.z > -6 && r.z - v.z < 48 && Math.abs(goal - v.u) < v.hw + 2.6) goal = v.plow ? Math.max(goal, .3) : clamp(goal, -1.5, 1.5);   // and the traffic
    const prev = r.u, rw = halfW(r.z) - 1; r.u = damp(r.u, clamp(goal + r.push * (lofMode() && lofHalf(-r.z) < 9 ? .4 : 1), -rw, rw), 3.5, dt);
    r.push = damp(r.push, 0, 1.5, dt);
    let under = 0, onSlope = 0;   // the kicker under the sled: they ride up it and take off from the lip
    for (const c of nearbyChunks(r.z)) for (const ramp of c.ramps) {      // they take the jumps too
      const lip = ramp.z - ramp.L / 2, du = Math.abs(r.u - ramp.u);
      if (!r.fly && zPrev > lip && r.z <= lip && du < ramp.w / 2 + .3) { r.fly = true; r.h = ramp.H; r.vh = ramp.big ? r.v * .2 + 7.6 : r.v * .16 + 7.5; r.g = ramp.big ? 19 : 0; }
      const lift = rampLift(ramp, r.u, r.z); if (lift > under) { under = lift; onSlope = Math.atan(ramp.H / ramp.L); }
    }
    { const lt = (-r.z) % HENG.every; if (!r.fly && !under && hasDrop(-r.z) && lt > HENG.lip + .5 && lt < HENG.lip + 6) { r.fly = true; r.h = .05; r.vh = 2.8; } }
    if (r.fly) { r.vh -= (r.g || PHYS.gravity) * dt; r.h = r.h + r.vh * dt + freeDrop(r.z) - freeDrop(zPrev); if (r.h <= under && r.vh <= 0) { r.h = under; r.vh = 0; r.g = 0; r.fly = false; } }
    else r.h = under;
    // bumping into each other pushes both aside; nobody falls
    if (!fin && Math.abs(r.z - P.z) < 1.6 && Math.abs(r.u - P.lat) < 1.15 && !P.air && r.h < .5) {
      const side = Math.sign(P.lat - r.u) || 1; P.tLat = clamp(P.tLat + side * 10 * dt, -latMax(P.z), latMax(P.z)); r.push -= side * 12 * dt;
    }
    const latV = (r.u - prev) / Math.max(dt, 1e-4); r.wob = Math.max(0, (r.wob || 0) - dt * 1.6);
    placeOnPath(r.root, r.u, r.z, r.h + sledLift(r.def.name), clamp(-Math.atan2(latV, Math.max(10, r.v)), -.5, .5), r.fly ? clamp(r.vh * .018, -.18, .14) : under ? onSlope : Math.atan((freeBumps(r.u, r.z - .7) - freeBumps(r.u, r.z + .7)) / 1.4) * .8);
    r.inner.rotation.z = clamp(-latV * .05, -.35, .35) + Math.sin(r.wob * 20) * r.wob * .35 + leanOnWall(r, r.u, r.z, r.h > .05, dt);
    {   // the same skid for them, turned to face up the hill
      const turn = slot ? finEase(clamp(1 - rem / 13, 0, 1)) : 0, side = slot ? Math.sign(slot.u) || -1 : 1;
      r.inner.rotation.y = side * FINISH.rivalTurn * turn;
      if (slot) {
        r.inner.rotation.z += side * .2 * Math.sin(Math.PI * turn);
        if (r.v > 4 && !r.fly && Math.random() < dt * 40) for (let i = 0; i < 2; i++) { wpos(r.u + rand(-.9, .9), r.z - rand(.5, 1.3), .08, _a); fx.emit(_a.x, _a.y, _a.z, rand(-1.6, 1.6), rand(1.2, 3.4), -r.v * rand(.7, 1.1), rand(.3, .6), rand(.12, .28), .8); }
      }
    }
    r.person.arms[0].rotation.x = 1.05 + Math.sin(RC.t * 8 + r.ph) * .2; r.person.arms[1].rotation.x = 1.05 + Math.cos(RC.t * 8 + r.ph) * .2;
    r.trail.push(r.u, r.z, r.h < .05, 0);
    wpos(r.u, r.z, .04, r.blob.position); r.blob.rotation.y = pathYaw(r.z);
  }
  if (!RC.done && -P.z >= RACE_LEN) raceFinish();
  if (!RC.done && (RC.hud -= dt) <= 0) {
    RC.hud = .2;
    const st = raceStandings();
    $('racePos').innerHTML = posHtml(st.findIndex(a => a.me) + 1, st.length);
    $('raceList').innerHTML = st.map((a, i) => a.me ? '' : `<div><b>${i + 1}</b><span>${a.name}</span><em>${a.z < P.z ? '+' : '−'}${Math.round(Math.abs(a.z - P.z))} m</em></div>`).join('');
  }
}
function raceFinish() {
  RC.done = true; RC.fin = RC.t - (-P.z - RACE_LEN) / Math.max(1, P.speed); RC.boost = 0; P.inv = 0;
  if (MP.on) mpFinish();
  finishStart();
  const st = raceStandings(), place = st.findIndex(a => a.me) + 1;
  const key = timeKey(), old = store.get(key, 0), record = !old || RC.fin < old;
  if (record) { store.set(key, RC.fin); store.set(ghostKey(), RC.rec); }
  $('raceTime').textContent = fmtClock(RC.fin);
  $('racePos').innerHTML = posHtml(place, st.length); sfx(place === 1 ? 'wave' : 'pickup'); buzz([30, 40, 60]);
  fx.burst(wpos(P.lat, P.z - 6, 3), 60, 8, 1.2, .8, 3, [3, 2.2, .8]);
  banner(place === 1 ? 'Du vant!' : 'Mål!', place + '. plass');
  if (CFG.n) calSave(CFG.n, RC.fin, place);
  lbAfterRun(Math.round(RC.fin * 1000), RC.rec.slice());
  const mc = CFG.n || MP.on ? null : mapRaceDone(place);   // medaljer bare mot de datastyrte (ellers holder det med én venn)
  const credit = LV.id === 'trollstigen' ? 'Veiform: © OpenStreetMap-bidragsytere' : LV.id === 'zermatt' ? 'Høyder og retning: © OpenStreetMap-bidragsytere' : LV.id === 'niseko' ? 'Løype og retning: © OpenStreetMap-bidragsytere · høyder: Open-Meteo' : LV.id === 'grindelwald' ? 'Løype og retning: © OpenStreetMap-bidragsytere · høyder: Open-Meteo' : LV.id === 'dolomittene' ? 'Løypeform: © OpenStreetMap-bidragsytere · høyder: Open-Meteo' : '';   // the map data's licence asks to be named
  setTimeout(() => {
    if (!RACE || !RC.done || state !== 'play' || (MP.on && MP.phase === 'lobby')) return;   // flerspiller: rommet kan alt være tilbake i lobbyen for ny runde
    $('raceTitle').textContent = place === 1 ? 'Du vant!' : place + '. plass';
    $('raceDay').textContent = CFG.n ? `Luke ${CFG.n} · ${CFG.name}` + (place <= 3 ? ` · ${MEDAL[place - 1]}medalje` : '') : (mc ? mc.line : '');
    $('raceQuit').textContent = CFG.n ? 'Til kalenderen' : (MAP.ret ? 'Til kartet' : 'Til start');
    $('raceSub').textContent = `${RACE_LEN} m på ${fmtTime(RC.fin)} · ${G.gates} porter · ${G.tricks} triks` + (record ? (old ? ` · ny rekord, ${fmtTime(old - RC.fin)} raskere!` : ' · ny rekord') : ` · ${fmtTime(RC.fin - old)} bak din beste`) +
      (mc && mc.unlocked.length ? ` · Ny bane åpnet: ${mc.unlocked.join(', ')}` : '') + (santa.caught ? ` · ${santa.caught} nissepakker (${nisseStore().n} samlet)` : '') + (credit ? ' · ' + credit : '') +
      (G.thievesHit ? ` · ${G.thievesHit} ${G.thievesHit > 1 ? 'tyver' : 'tyv'} truffet` : '') +
      (G.finalJump ? ` · sluttsprang ${fmtLen(G.finalJump.m)}` + (G.finalJump.record ? ' (hopprekord!)' : ` (rekord ${fmtLen(G.finalJump.best)})`) : '');
    $('raceRes').innerHTML = raceStandings().map((a, i) => {   // riders still on the course get the time they are heading for
      const t = a.fin || RC.t + (RACE_LEN + a.z) / Math.max(10, a.v || 20);
      return `<li class="${a.me ? 'me' : ''}"><span>${i + 1}. ${a.name}</span><span>${fmtTime(t)}</span></li>`; }).join('');
    if (MP.on) mpRenderEnd();   // ekte navn kan ikke settes inn som HTML: flerspiller tegner listen selv
    show('raceEnd', true);
  }, (fin.T + FINISH.hold) * 1000);
}
/* ---- the advent calendar: a new course opens each day from 1 to 24 December ---- */
const ADVENT = { year: 2026, test: false };   // test: shows the button that opens every door. MUST be false in a public version.
const MEDAL = ['Gull', 'Sølv', 'Bronse'];
let calAll = false, calReturnLv = null;
const calOpen = n => calAll || Date.now() >= new Date(ADVENT.year, 11, n).getTime();
const calResults = () => store.get('sj_advent_' + ADVENT.year, {});
function calSave(n, time, place) {
  const all = calResults(), old = all[n] || {};
  all[n] = { t: old.t ? Math.min(old.t, time) : time, place: old.place ? Math.min(old.place, place) : place };
  store.set('sj_advent_' + ADVENT.year, all);
}
function setCourse(day) {   // call before resetWorld
  CFG = day || COURSE0; RACE_LEN = CFG.len; HENG.len = CFG.drop[0]; HENG.drop = CFG.drop[1]; HENG.only = CFG.drops || null;
  if (GFX && !URLP.mood) GFX.sky.forced = CFG.mood || null;
}
/* a themed race of its own, outside the chase and the calendar */
const FL_COURSE = { lv: 'floyen', name: 'Fløyen – Jul over Bergen', len: 1600, parts: ['vidda'], bumps: .4, mounds: .35, drop: [46, 15], drops: [1, 2, 3, 4, 5], ai: -.25, mood: 'floyen', n: 0, thiefEvery: 460, throws: 2 };
const ZM_COURSE = { lv: 'zermatt', name: 'Zermatt – Matterhorn', len: 2000, parts: ['vidda'], bumps: .4, mounds: .35, drop: [56, 20], drops: [1, 3, 5, 6, 7, 8], ai: -.3, mood: 'zermatt', n: 0, thiefEvery: 460, throws: 2 };
const DL_COURSE = { lv: 'dolomittene', name: 'Dolomittene – Tre Cime', len: 2000, parts: ['vidda'], bumps: .4, mounds: .35, drop: [64, 20], drops: [1, 2, 3, 4, 6, 7, 8], ai: -.3, mood: 'dolomittene', n: 0, thiefEvery: 460, throws: 2 };
const NI_COURSE = { lv: 'niseko', name: 'Niseko – Yotei', len: 2000, parts: ['vidda'], bumps: .32, mounds: .5, drop: [56, 20], drops: [1, 2, 4, 5, 7, 8], ai: -.7, mood: 'niseko', n: 0, thiefEvery: 520, throws: 2 };
const GW_COURSE = { lv: 'grindelwald', name: 'Grindelwald – Alpeekspressen', len: 2000, parts: ['vidda'], bumps: .5, mounds: .4, drop: [60, 24], drops: [1, 3, 5, 8], ai: -.9, mood: 'grindel', n: 0, thiefEvery: 520, throws: 2 };
const TS_COURSE = { lv: 'trollstigen', name: 'Trollstigen – De elleve svingene', len: 3000, parts: ['vidda'], bumps: .28, mounds: .3, drop: [48, 15], drops: [1, 4, 5, 14], ai: -.35, mood: 'trollblaa', n: 0, throws: 2,
  thiefAt: 2380, thiefEvery: 140, groomAt: [695, 2320], santaAt: 1010, santaBelow: true };   // the events sit where the brief puts them
const HOPP_COURSE = { lv: 'hoppbakken', name: 'Hoppbakken', len: 1400, parts: ['vidda', 'hopp', 'skog', 'hopp', 'slalam', 'spurt'], bumps: .7, mounds: .6, drop: [50, 21], drops: [2, 4, 6], ai: -.6, mood: 'hoppkveld', n: 0 };
const LOFOTEN_COURSE = { lv: 'lofoten', name: 'Lofoten', len: 1400, parts: ['vidda', 'hopp', 'vidda', 'slalam', 'vidda', 'hopp'], bumps: .8, mounds: .9, drop: [56, 17], drops: [3], ai: -.6, mood: 'lofoten', n: 0 };
function startTheme(course) {
  if (calReturnLv === null) calReturnLv = LV.id;
  setCourse(course); if (LV.id !== course.lv) switchLevel(course.lv);
  startGame(false, 'race');
}
function renderCalendar() {
  const res = calResults(), now = new Date(), days = window.SJ_DAYS || [];
  const first = new Date(ADVENT.year, 11, 1), open = days.filter(d => calOpen(d.n)).length;
  const wait = Math.ceil((first - now) / 864e5);
  $('calInfo').textContent = calAll ? 'Testvisning: alle lukene er åpne.' : open ? `${open} av 24 luker er åpne · ${Object.keys(res).length} fullført` : `Første luke åpner 1. desember – ${wait === 1 ? 'i morgen' : 'om ' + wait + ' dager'}.`;
  $('calGrid').innerHTML = days.map(d => {
    const o = calOpen(d.n), r = res[d.n], today = now.getFullYear() === ADVENT.year && now.getMonth() === 11 && now.getDate() === d.n;
    return `<button class="door${o ? '' : ' locked'}${today ? ' today' : ''}" data-n="${d.n}" ${o ? '' : 'disabled'} aria-label="Luke ${d.n}${o ? ', ' + d.name : ', låst'}">
      ${r && r.place <= 3 ? `<i class="m${r.place}"></i>` : ''}<b>${d.n}</b><span>${o ? d.name : d.n + '. des.'}</span>${r ? `<em>${fmtTime(r.t)}</em>` : o ? `<span>${d.len} m</span>` : ''}</button>`;
  }).join('');
  $('calTest').style.display = ADVENT.test ? '' : 'none';
  $('calTest').textContent = calAll ? 'Vis ekte låsing' : 'Åpne alle';
}
function showCalendar(on) { if (on) renderCalendar(); show('calendar', on); show('title', !on && state === 'title'); }
/* ---- banekart: én liste, én linje per bane. Nye baner legges til i COURSE_MAP. ----
   id      unik nøkkel (medalje lagres som sj_medal_<id>)
   name    tittel · place sted · blurb kort tekst · icon nøkkel i MAP_ICONS
   ll      [breddegrad, lengdegrad] på 3D-kartet (off [dx,dy] = piksler å skyve nålen for å unngå overlapp)
   x,y     posisjon på den flate reservetavla (0-600 x 0-860; Alpene-innsettet ligger under y 700) · side 'l'|'r' = hvor etiketten står
   need    (ubrukt: rekkefølgen i COURSE_ORDER styrer låsene) · medal true = banen gir medalje i kappløp
   cfg     () => kappløpsbanen (CFG-objektet) slik at resultatskjermen finner banen · rec {key, kind:'time'|'score'} = rekord som vises
   prep    valgfri () => Promise som må være ferdig før start · start  () => starter banen
   Eksempel (Zermatt):  { id:'zermatt', name:'Zermatt', place:'Matterhorn, Sveits', ll:[46.02,7.75], x:170, y:775, side:'r', icon:'matterhorn', need:5, medal:true,
     cfg:()=>ZE_COURSE, rec:{key:'sj_race'+ZE_COURSE.len+'_zermatt', kind:'time'}, blurb:'…', start:()=>startTheme(ZE_COURSE) }  */
const MEDAL_PTS = [3, 2, 1];   // gull, sølv, bronse
const COURSE_MAP = [
  { id: 'park', name: 'Parken', place: 'Julaften i byen', x: 188, y: 592, ll: [59.92, 10.74], off: [10, 16], side: 'r', icon: 'tree', need: 0, medal: false, rec: { key: 'sj_best', kind: 'score' }, blurb: 'Jakten på tyvene, tre filer.', start: () => { if (LV.id !== 'park') { switchLevel('park'); resetWorld(false); } startGame(true); } },
  { id: 'floyen', name: 'Fløyen', place: 'Jul over Bergen', x: 46, y: 534, ll: [60.397, 5.343], side: 'l', icon: 'funi', need: 0, medal: true, cfg: () => FL_COURSE, rec: { key: 'sj_race1600_floyen', kind: 'time' }, blurb: 'Bratt fra Fløyen ned mot havnen.', prep: () => loadBergen(), start: () => startTheme(FL_COURSE) },
  { id: 'tirol', name: 'Tirol', place: 'Julenatt i Alpene', x: 372, y: 776, ll: [47.45, 12.39], side: 'r', icon: 'peaks', need: 1, medal: false, rec: { key: 'sj_best_tirol', kind: 'score' }, blurb: 'Bratt. Raskt. Alpelandsby.', start: () => { if (LV.id !== 'tirol') { switchLevel('tirol'); resetWorld(false); } startGame(true); } },
  { id: 'hoppbakken', name: 'Hoppbakken', place: 'Hopprenn i flomlys', x: 158, y: 512, ll: [59.964, 10.668], off: [-6, -16], side: 'l', icon: 'jump', need: 2, medal: true, cfg: () => HOPP_COURSE, rec: { key: 'sj_race1400_hoppbakken', kind: 'time' }, blurb: 'Seks hopp og et sluttsprang.', start: () => startTheme(HOPP_COURSE) },
  { id: 'lofoten', name: 'Lofoten', place: 'Vinternatt i Lofoten', x: 222, y: 176, ll: [68.2, 14.6], side: 'l', icon: 'lofoten', need: 3, medal: true, cfg: () => LOFOTEN_COURSE, rec: { key: 'sj_race1400_lofoten', kind: 'time' }, blurb: 'Svingete løype mellom hav og fjell.', start: () => startTheme(LOFOTEN_COURSE) },
  { id: 'trollstigen', name: 'Trollstigen', place: 'De elleve svingene', x: 88, y: 442, ll: [62.456, 7.668], side: 'l', icon: 'road', need: 4, medal: true, cfg: () => TS_COURSE, rec: { key: 'sj_race3000_trollstigen', kind: 'time' }, blurb: 'Ekte veiform, hårnåler og trafikk.', start: () => startTheme(TS_COURSE) },
  { id: 'dolomittene', name: 'Dolomittene', place: 'Tre Cime i solnedgang', x: 470, y: 728, ll: [46.619, 12.303], side: 'l', icon: 'peaks', need: 5, medal: true, cfg: () => DL_COURSE, rec: { key: 'sj_race2000_dolomittene', kind: 'time' }, blurb: 'Tre tårn i alpeglød, smale juv og en steinport.', prep: () => loadDolomittene(), start: () => startTheme(DL_COURSE) },
];
/* Rekkefølgen er progresjonen: bane N åpnes når bane N-1 er klart (medalje for kappløp, rekord for parken/Tirol).
   Lås opp alt for testing: localStorage.sj_unlock_all = 1 (eller __map.unlockAll()). */
const COURSE_ORDER = ['park', 'grindelwald', 'niseko', 'floyen', 'tirol', 'hoppbakken', 'lofoten', 'trollstigen', 'dolomittene'];
COURSE_MAP.sort((a, b) => { const i = COURSE_ORDER.indexOf(a.id), j = COURSE_ORDER.indexOf(b.id); return (i < 0 ? 99 : i) - (j < 0 ? 99 : j); });
const MAP_ICONS = {
  tree: '<path d="M24 6 L34 20 H28 L38 32 H27 V40 H21 V32 H10 L20 20 H14 Z" fill="currentColor"/>',
  funi: '<path d="M6 40 L42 14" stroke="currentColor" stroke-width="3" fill="none"/><rect x="18" y="20" width="14" height="10" rx="2" transform="rotate(-35 25 25)" fill="currentColor"/><path d="M6 42 H42" stroke="currentColor" stroke-width="3"/>',
  peaks: '<path d="M4 40 L18 14 L26 28 L32 20 L44 40 Z" fill="currentColor"/>',
  jump: '<path d="M6 12 L30 34 H44" stroke="currentColor" stroke-width="3.5" fill="none" stroke-linecap="round"/><circle cx="36" cy="22" r="4" fill="currentColor"/><path d="M6 40 H44" stroke="currentColor" stroke-width="3"/>',
  lofoten: '<path d="M2 36 L10 14 L16 26 L22 10 L30 30 L36 20 L46 36 Z" fill="currentColor"/><path d="M2 42 q6 -4 12 0 t12 0 t12 0 t8 0" stroke="currentColor" stroke-width="2.5" fill="none"/>',
  road: '<path d="M10 42 H34 Q40 42 40 36 Q40 30 34 30 H14 Q8 30 8 24 Q8 18 14 18 H34 Q40 18 40 12 V8" stroke="currentColor" stroke-width="5" fill="none" stroke-linecap="round"/>',
  matterhorn: '<path d="M4 42 L22 6 L26 14 L30 12 L44 42 Z" fill="currentColor"/>',
};
const MAP = { sel: null, ret: false, busy: false, timer: 0, target: null };
const mapOpen = () => !$('map').classList.contains('hidden');
const medalOf = id => store.get('sj_medal_' + id, 0) | 0;   // 1 gull, 2 sølv, 3 bronse, 0 ingen
function medalScore() {
  let n = 0;
  for (const c of COURSE_MAP) { const m = medalOf(c.id); if (m) n += MEDAL_PTS[m - 1]; }
  return n;
}
const mapCleared = c => c.medal ? medalOf(c.id) > 0 : !!(c.rec && store.get(c.rec.key, 0));
const mapPrev = c => COURSE_MAP[COURSE_MAP.indexOf(c) - 1] || null;
function mapUnlocked(c) {   // linjært: åpen hvis første, hvis forrige er klart, eller hvis noe senere allerede er klart (gamle lagringer)
  if (store.get('sj_unlock_all', 0)) return true;
  const i = COURSE_MAP.indexOf(c); if (i <= 0) return true;
  for (let j = COURSE_MAP.length - 1; j >= i - 1; j--) if (mapCleared(COURSE_MAP[j])) return true;
  return false;
}
function mapSeen() { const s = store.get('sj_map_seen', null); return s || COURSE_MAP.filter(mapUnlocked).map(c => c.id); }
function mapRaceDone(place) {   // kalles fra raceFinish: lagrer medalje og sier hva som åpnet seg
  const c = COURSE_MAP.find(c => c.cfg && c.cfg() === CFG); if (!c) return null;
  const before = medalScore(), open0 = COURSE_MAP.filter(mapUnlocked).map(x => x.id), old = medalOf(c.id);
  if (store.get('sj_map_seen', null) === null) store.set('sj_map_seen', open0);
  if (c.medal && place <= 3 && (!old || place < old)) store.set('sj_medal_' + c.id, place);
  const unlocked = COURSE_MAP.filter(x => mapUnlocked(x) && !open0.includes(x.id)).map(x => x.name);
  return { c, unlocked, line: c.name + (place <= 3 && c.medal ? ` · ${MEDAL[place - 1]}medalje` : ''), gained: medalScore() - before };
}
function mapRecord(c) {
  if (!c.rec) return '';
  const v = store.get(c.rec.key, 0); if (!v) return 'Ikke kjørt ennå';
  return c.rec.kind === 'time' ? 'Rekord · ' + fmtTime(v) : 'Rekord · ' + (+v).toLocaleString('nb-NO') + ' poeng';
}
/* ---- 3D-kart: Norge og Europa (art/map3d_*, laget av tools/map3d.py). Faller tilbake til den flate tavla hvis WebGL/bildene mangler. ---- */
const MAP3 = { ok: false, loading: null, raf: 0, tilt: .85, yaw: 0, fov: 34, goal: null, exag: 8, vel: { x: 0, z: 0 }, quality: isTouch ? 'medium' : 'high', SLAB: .9, SEA: .3, BASE: -1 };
function map3Init() {
  if (MAP3.loading) return MAP3.loading;
  const img = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
  return MAP3.loading = (async () => {
    const meta = await (await fetch('art/map3d.json')).json(), pm = await (await fetch('art/map3d_p.json')).json();
    const [himg, cimg, fimg, nimg, pimg, iimg] = await Promise.all([img('art/map3d_h.png'), img('art/map3d_c.jpg'), img('art/map3d_f.png'), img('art/map3d_n.png'), img('art/map3d_p.jpg'), img('art/map3d_i.png')]);
    const grab = im => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0); return { d: x.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height }; };
    const H = grab(himg), F = grab(fimg), HW = H.w, HH = H.h, px = H.d, { SLAB, SEA, BASE } = MAP3;
    const WD = 100, DD = WD / meta.aspect, HSm = .00005 * MAP3.exag;   // 1 enhet ≈ 20 km
    const mAt = (i, j) => { const o = (Math.max(0, Math.min(HH - 1, j)) * HW + Math.max(0, Math.min(HW - 1, i))) * 4; return ((px[o] << 8) | px[o + 1]) / 8 - 1000; };
    const hm = (x, z) => { const fx = Math.min(HW - 1.001, Math.max(0, x / WD * (HW - 1))), fz = Math.min(HH - 1.001, Math.max(0, z / DD * (HH - 1))), ix = fx | 0, iz = fz | 0, ax = fx - ix, az = fz - iz, g = (i, j) => Math.max(0, mAt(i, j));
      return (g(ix, iz) * (1 - ax) + g(ix + 1, iz) * ax) * (1 - az) + (g(ix, iz + 1) * (1 - ax) + g(ix + 1, iz + 1) * ax) * az; };
    const isLand = (x, z, r) => { let n = 0; for (const [dx, dz] of [[-r, -r], [r, -r], [-r, r], [r, r], [0, 0]]) { if (mAt(Math.round((x + dx) / WD * (HW - 1)), Math.round((z + dz) / DD * (HH - 1))) > 0) n++; } return n >= 3; };
    const topY = (x, z, r = .12) => isLand(x, z, r) ? SLAB + Math.max(3, hm(x, z)) * HSm : 0;           // kloss: land hever seg over havet
    const hAt = (x, z) => { const m = hm(x, z); return m > 0 ? SLAB + m * HSm : 0; };                   // stedshøyde for nåler og småting
    const mask = (x, z, ch) => F.d[((Math.min(F.h - 1, z / DD * (F.h - 1)) | 0) * F.w + (Math.min(F.w - 1, x / WD * (F.w - 1)) | 0)) * 4 + ch] / 255;
    const renderer = new THREE.WebGLRenderer({ canvas: $('mapGL'), antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5)); renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.3;
    const hiQ = MAP3.quality === 'high'; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const sk = document.createElement('canvas'); sk.width = 4; sk.height = 256; { const g = sk.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 256); gr.addColorStop(0, '#16284f'); gr.addColorStop(.45, '#3d5f93'); gr.addColorStop(.8, '#b9bfc9'); gr.addColorStop(1, '#e8cfb0'); g.fillStyle = gr; g.fillRect(0, 0, 4, 256); }
    const skyTex = new THREE.CanvasTexture(sk); skyTex.colorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene(); scene.background = skyTex; const FOG = new THREE.Color('#aeb9c8'); scene.fog = new THREE.Fog(FOG, 170, 420);
    const camera = new THREE.PerspectiveCamera(MAP3.fov, 1, .5, 800);
    // ---- klossen: terreng med klippekanter, og lagdelte sider rundt ----
    const SX = hiQ ? 440 : 280, SZ = Math.round(SX / meta.aspect), geo = new THREE.PlaneGeometry(WD, DD, SX, SZ); geo.rotateX(-Math.PI / 2); geo.translate(WD / 2, 0, DD / 2);
    const pos = geo.attributes.position; for (let i = 0; i < pos.count; i++) pos.setY(i, topY(pos.getX(i), pos.getZ(i), WD / SX * .45));
    geo.computeVertexNormals();
    const skirt = (() => {   // fire vegger fra kanten og ned til bordet
      const N = 260, P = [], I = [], NR = []; const add = (fx, fz, nx, nz, n) => { const o = P.length / 3; for (let i = 0; i <= n; i++) { const t = i / n, [x, z] = [fx(t), fz(t)], y = Math.max(topY(x, z, .2), SEA + .02); P.push(x, y, z, x, BASE, z); NR.push(nx, 0, nz, nx, 0, nz); if (i < n) { const a = o + i * 2; I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } } };
      add(t => t * WD, () => 0, 0, -1, N); add(t => t * WD, () => DD, 0, 1, N); add(() => 0, t => t * DD, -1, 0, N); add(() => WD, t => t * DD, 1, 0, N);
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(NR, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(P.length / 3 * 2), 2)); g.setIndex(I); return g; })();
    const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const tex = new THREE.Texture(cimg); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = aniso; tex.needsUpdate = true;
    const bump = new THREE.Texture(nimg); bump.wrapS = bump.wrapT = THREE.RepeatWrapping; bump.repeat.set(70, 70 / meta.aspect); bump.anisotropy = aniso; bump.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: .92, metalness: 0, bumpMap: bump, bumpScale: 2.4 });
    const strata = sh => {   // klippesider: lagdelt jord/stein med snølokk
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWP = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;\nfloat h21(vec2 p){return fract(sin(dot(p,vec2(41.3,289.1)))*43758.5453);}\nfloat vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}')
        .replace('#include <map_fragment>', `#include <map_fragment>
        { vec3 upV = normalize((viewMatrix * vec4(0.,1.,0.,0.)).xyz); float wall = 1. - smoothstep(.28, .6, dot(normalize(vNormal), upV));
          float y = vWP.y, nz = vn(vWP.xz * 9. + y * 3.), s = y * 6.2 + nz * 1.6; float band = .5 + .5 * sin(s * 2.2) * .6 + .5 * sin(s * 5.9 + 1.3) * .3;
          vec3 c1 = vec3(.20,.15,.11), c2 = vec3(.41,.31,.22), c3 = vec3(.52,.50,.47); vec3 st = mix(c1, c2, clamp(band, 0., 1.)); st = mix(st, c3, smoothstep(.72, .95, vn(vec2(vWP.x * 5. + vWP.z * 5., s * 1.7)))); st *= .75 + .5 * vn(vWP.xz * 38. + y * 11.);
          st = mix(st, vec3(.92, .95, .98), smoothstep(${(SLAB + .05).toFixed(2)} + nz * .35, ${(SLAB + .5).toFixed(2)} + nz * .35, y) * .9);
          diffuseColor.rgb = mix(diffuseColor.rgb, st, wall); }`);
    };
    mat.onBeforeCompile = strata;
    const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = hiQ; mesh.receiveShadow = true; scene.add(mesh);
    const skirtMesh = new THREE.Mesh(skirt, mat); skirtMesh.receiveShadow = true; scene.add(skirtMesh);
    // ---- pergamentbordet ----
    const pTex = new THREE.Texture(pimg); pTex.colorSpace = THREE.SRGBColorSpace; pTex.anisotropy = aniso; pTex.needsUpdate = true;
    const table = new THREE.Mesh(new THREE.PlaneGeometry(pm.x1 - pm.x0, pm.z1 - pm.z0).rotateX(-Math.PI / 2).translate((pm.x0 + pm.x1) / 2, BASE - .005, (pm.z0 + pm.z1) / 2), new THREE.MeshStandardMaterial({ map: pTex, roughness: 1, metalness: 0 })); table.receiveShadow = true; scene.add(table);
    // ---- lys: lav, varm sol og kjølig himmellys ----
    scene.add(new THREE.HemisphereLight(0xc4d6f5, 0x8a7a68, 1.5));
    const sun = new THREE.DirectionalLight(0xffd8ab, 3.0); sun.castShadow = true; sun.shadow.mapSize.set(hiQ ? 2048 : 1024, hiQ ? 2048 : 1024); sun.shadow.bias = -.0004; sun.shadow.normalBias = .05; sun.shadow.radius = 3; scene.add(sun, sun.target);
    // ---- vann: is langs kysten, mørk vinterhavblå, fresnel og solglimt ----
    const mkTex = (im, linear) => { const t = new THREE.Texture(im); t.needsUpdate = true; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; t.colorSpace = THREE.NoColorSpace; return t; };
    const wMat = new THREE.ShaderMaterial({ transparent: false, toneMapped: true,
      uniforms: { tH: { value: mkTex(himg) }, tI: { value: mkTex(iimg) }, uT: { value: 0 }, uSun: { value: new THREE.Vector3(-.62, .5, -.42).normalize() }, uFog: { value: FOG }, uSky: { value: new THREE.Color('#9db4d0') },
        uDeep: { value: new THREE.Color('#071d2c') }, uMid: { value: new THREE.Color('#1a5063') }, uShallow: { value: new THREE.Color('#3f8590') }, uIce: { value: new THREE.Color('#dde9f1') }, uFn: { value: 170 }, uFf: { value: 420 } },
      vertexShader: 'varying vec2 vUv; varying vec3 vW; void main(){ vUv = uv; vec4 w = modelMatrix * vec4(position,1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `uniform sampler2D tH, tI; uniform float uT, uFn, uFf; uniform vec3 uSun, uFog, uSky, uDeep, uMid, uShallow, uIce; varying vec2 vUv; varying vec3 vW;
        float h21(vec2 p){return fract(sin(dot(p,vec2(41.3,289.1)))*43758.5453);}
        float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y);}
        void main(){
          float b = texture2D(tH, vUv).b * 255. / 8.; float depth = max(b * b, 3.);
          vec3 c = mix(uShallow, uMid, smoothstep(3., 40., depth)); c = mix(c, uDeep, smoothstep(40., 260., depth));
          vec2 p = vW.xz; float t = uT;
          vec3 n = normalize(vec3(.05*(sin(p.x*2.1+t*.9)+sin(p.y*1.7-t*.7)+.5*sin((p.x+p.y)*4.3+t*1.3)), 1., .05*(sin(p.y*2.3+t*.8)+sin(p.x*1.5+t*.6)+.5*sin((p.x-p.y)*3.7-t*1.1))));
          float ice = texture2D(tI, vUv).r; float fl = vn(p * 3.2) * .6 + vn(p * 11.) * .4; ice = smoothstep(.28, .62, ice * (.65 + fl * .7));
          float crack = smoothstep(.02, 0., abs(vn(p * 6.5) - .5)) * .35;
          vec3 icec = uIce * (.82 + .18 * fl) - crack * .25; n = normalize(mix(n, vec3(0., 1., 0.), ice * .9));
          vec3 V = normalize(cameraPosition - vW); float fr = .02 + .5 * pow(1. - max(dot(n, V), 0.), 4.);
          c = mix(c, uSky, fr * .8); c = mix(c, icec, ice);
          vec3 R = reflect(-uSun, n); float sp = pow(max(dot(R, V), 0.), 100.); c += vec3(1., .8, .55) * sp * (.75 - ice * .45);
          float d = length(cameraPosition - vW); c = mix(c, uFog, smoothstep(uFn, uFf, d));
          gl_FragColor = vec4(c, 1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }` });
    const wgeo = new THREE.PlaneGeometry(WD, DD, 1, 1); wgeo.rotateX(-Math.PI / 2); wgeo.translate(WD / 2, SEA, DD / 2);
    scene.add(new THREE.Mesh(wgeo, wMat));
    // ---- småting: snødekte graner, hus med lys i vinduene, landemerker (dekor, ikke ekte steder) ----
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const nT = hiQ ? 26000 : 10000;
    const cone = (r, h, y0, c0, c1) => { const g = new THREE.ConeGeometry(r, h, 6, 3).translate(0, y0 + h / 2, 0), p = g.attributes.position, cols = []; for (let i = 0; i < p.count; i++) { const t = (p.getY(i) - y0) / h, c = new THREE.Color(c0).lerp(new THREE.Color(c1), Math.pow(t, .8)); cols.push(c.r, c.g, c.b); } g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3)); return g; };
    const tg = mergeGeometries([cone(.5, 1.0, .1, '#1f4430', '#dfeaf0'), cone(.4, .9, .6, '#244b36', '#f4f8fb'), cone(.28, .7, 1.05, '#2a5640', '#ffffff')]);
    const trees = new THREE.InstancedMesh(tg, new THREE.MeshStandardMaterial({ roughness: .9, vertexColors: true }), nT); trees.frustumCulled = false;
    const dm = new THREE.Object3D(), tc = new THREE.Color(); let k = 0, guard = 0;
    while (k < nT && guard++ < nT * 80) { const x = rnd() * WD, z = rnd() * DD, f = mask(x, z, 0); if (rnd() > f * 1.15 || mask(x, z, 2) > .55 || hAt(x, z) <= SLAB + .002 || !isLand(x, z, .15)) continue;
      const sc = .085 + rnd() * .085; dm.position.set(x, hAt(x, z) - .01, z); dm.rotation.set(0, rnd() * 6, 0); dm.scale.set(sc, sc * (.9 + rnd() * .5), sc); dm.updateMatrix(); trees.setMatrixAt(k, dm.matrix);
      const v = .8 + rnd() * .2; tc.setRGB(v, v, v); trees.setColorAt(k, tc); k++; }
    trees.count = k; trees.instanceMatrix.needsUpdate = true; trees.instanceColor.needsUpdate = true; scene.add(trees);
    const my = lat => Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));
    const inb = ([lat, lon]) => lon >= meta.lon0 && lon <= meta.lon1 && lat >= meta.lat0 && lat <= meta.lat1;
    const outs = COURSE_MAP.filter(c => c.ll && !inb(c.ll)), isl = {}; outs.forEach((c, i) => { isl[c.id] = new THREE.Vector3(WD + 26, SLAB + .02, DD * .5 + i * 17); });   // steder utenfor kartet får en egen liten kloss på bordet
    const ll2 = ([lat, lon]) => { if (!inb([lat, lon])) { const c = outs.find(c => c.ll[0] === lat && c.ll[1] === lon); return c ? isl[c.id].clone() : new THREE.Vector3(WD + 26, SLAB, DD * .5); } const x = (lon - meta.lon0) / (meta.lon1 - meta.lon0) * WD, z = (meta.my1 - my(lat)) / (meta.my1 - meta.my0) * DD; return new THREE.Vector3(x, hAt(x, z), z); };
    const bodyG = new THREE.BoxGeometry(.3, .2, .2).translate(0, .1, 0), roofG = new THREE.CylinderGeometry(.19, .19, .34, 3, 1).rotateZ(Math.PI / 2).rotateX(Math.PI / 2).scale(1, 1, 1).translate(0, .27, 0);
    const spots = [];   // [lat, lon, antall, radius, farge-valg]
    COURSE_MAP.filter(c => c.ll).forEach(c => spots.push([c.ll[0], c.ll[1], 22, .75, c.id === 'lofoten' ? 'rorbu' : 'sted']));
    [[59.91, 10.75, 70, 1.5], [60.39, 5.32, 60, 1.3], [63.43, 10.4, 40, 1.1], [69.65, 18.96, 28, 1], [58.97, 5.73, 34, 1], [59.33, 18.07, 70, 1.5], [57.7, 11.97, 50, 1.3], [55.68, 12.57, 70, 1.5], [60.17, 24.94, 50, 1.3], [53.55, 10, 60, 1.4], [52.37, 4.9, 50, 1.3], [52.52, 13.4, 70, 1.6], [48.14, 11.58, 50, 1.3], [47.37, 8.54, 40, 1.1], [47.27, 11.4, 28, .9], [48.2, 16.37, 50, 1.3], [50.08, 14.43, 44, 1.2], [45.46, 9.19, 60, 1.4], [67.28, 14.4, 20, .8], [58.15, 8, 24, .8]].forEach(c => spots.push([c[0], c[1], c[2], c[3], 'by']));
    const hb = [], rf = [], hc = []; const pal = { sted: [0xa63a2c, 0xa63a2c, 0xc4a05a, 0xe8e2d4, 0x6c5a49], rorbu: [0x9b2a22, 0xb23a28, 0x9b2a22, 0xcbb07a], by: [0xc9b99d, 0xb6845f, 0xa63a2c, 0xdfd6c3, 0x8c7a66] };
    const lightPts = [];
    for (const [la, lo, n, rad, kind] of spots) { const c = ll2([la, lo]); for (let i = 0, tries = 0; i < n && tries < n * 30; tries++) { const a = rnd() * 6.283, r = rad * Math.sqrt(rnd()), x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r; if (x < 1 || x > WD - 1 || z < 1 || z > DD - 1 || !isLand(x, z, .1) || hAt(x, z) < SLAB + .002) continue;
      const sc = (kind === 'by' ? .13 : .16) + rnd() * .06, ry = Math.round(rnd() * 2) * Math.PI / 2 + (rnd() - .5) * .2; dm.position.set(x, hAt(x, z) - .005, z); dm.rotation.set(0, ry, 0); dm.scale.set(sc * (kind === 'by' ? 1.1 : 1), sc * (kind === 'by' && rnd() < .3 ? 1.9 : 1), sc); dm.updateMatrix(); hb.push(dm.matrix.clone()); hc.push(pal[kind][(rnd() * pal[kind].length) | 0]);
      lightPts.push(x + Math.cos(ry + 1.57) * sc * .16, hAt(x, z) + sc * .12, z - Math.sin(ry + 1.57) * sc * .16); i++; } }
    const houses = new THREE.InstancedMesh(bodyG, new THREE.MeshStandardMaterial({ roughness: .85, emissive: 0x2a1708 }), hb.length), roofs = new THREE.InstancedMesh(roofG, new THREE.MeshStandardMaterial({ roughness: .9, color: 0xf2f6fa }), hb.length);
    hb.forEach((m, i) => { houses.setMatrixAt(i, m); roofs.setMatrixAt(i, m); tc.setHex(hc[i]); houses.setColorAt(i, tc); }); houses.frustumCulled = roofs.frustumCulled = false; houses.castShadow = roofs.castShadow = false; scene.add(houses, roofs);
    const dot = document.createElement('canvas'); dot.width = dot.height = 64; { const g = dot.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.25, 'rgba(255,255,255,.7)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); }
    const dotTex = new THREE.CanvasTexture(dot);
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(lightPts, 3));
    const lights = new THREE.Points(lg, new THREE.PointsMaterial({ map: dotTex, color: 0xffb04a, size: .22, sizeAttenuation: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })); lights.frustumCulled = false; scene.add(lights);
    // landemerker
    const mk = (geom, color, x, y, z, ry = 0, rot) => { const m = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ color, roughness: .8 })); m.position.set(x, y, z); m.rotation.set(0, ry, 0); if (rot) m.rotation.z = rot; m.castShadow = true; scene.add(m); return m; };
    const lm = id => { const c = COURSE_MAP.find(c => c.id === id); return c && c.ll ? ll2(c.ll) : null; };
    { const m2 = new THREE.MeshStandardMaterial({ color: 0xeef2f6, roughness: .9 }); m2.onBeforeCompile = strata;
      outs.forEach(c => { const q = isl[c.id], cyl = new THREE.Mesh(new THREE.CylinderGeometry(6.5, 6.8, SLAB - BASE + .02, 40, 1).translate(q.x, (SLAB + BASE) / 2, q.z), m2); cyl.castShadow = cyl.receiveShadow = true; scene.add(cyl);
        mk(new THREE.ConeGeometry(2.6, 3.4, 7), 0xf4f8fb, q.x, q.y + 1.7, q.z, .3); mk(new THREE.ConeGeometry(1.4, 2.0, 7), 0xdfe8ef, q.x + 2.4, q.y + 1.0, q.z + 1.6, 1);
        for (let i = 0; i < 16; i++) { const a = rnd() * 6.28, r = 3.4 + rnd() * 2.4, h = .45 + rnd() * .35; mk(new THREE.ConeGeometry(.22, h, 6), 0x24493a, q.x + Math.cos(a) * r, q.y + h / 2, q.z + Math.sin(a) * r); } }); }
    let p = lm('hoppbakken'); if (p) { mk(new THREE.BoxGeometry(.9, .06, .16), 0xe6ecf2, p.x + .45, p.y + .62, p.z - .5, .6, -.5); mk(new THREE.BoxGeometry(.1, .9, .1), 0xc9d3dc, p.x + .86, p.y + .42, p.z - .72, .6); mk(new THREE.BoxGeometry(.3, .08, .2), 0xe6ecf2, p.x + .9, p.y + .88, p.z - .72, .6); }   // hoppbakke
    p = lm('floyen'); if (p) { const g = new THREE.BoxGeometry(.04, .04, 1.1); const m = mk(g, 0xb9b2a6, p.x - .35, p.y - .02, p.z + .45, .62); m.rotation.x = .22; mk(new THREE.BoxGeometry(.18, .1, .18), 0xa63a2c, p.x, p.y + .05, p.z, .3); }   // Fløibanen
    p = lm('tirol'); if (p) { mk(new THREE.BoxGeometry(.22, .2, .3), 0xefe8da, p.x + .3, p.y + .1, p.z, 0); mk(new THREE.BoxGeometry(.12, .5, .12), 0xefe8da, p.x + .3, p.y + .25, p.z - .2, 0); mk(new THREE.SphereGeometry(.11, 10, 8), 0x3a8a62, p.x + .3, p.y + .56, p.z - .2); mk(new THREE.ConeGeometry(.05, .25, 8), 0x3a8a62, p.x + .3, p.y + .76, p.z - .2); }   // kirke med løkkuppel
    p = lm('trollstigen'); if (p) { const pts = []; for (let i = 0; i < 12; i++) pts.push(new THREE.Vector3(p.x + (i % 2 ? .55 : -.55) * (1 - i * .02), p.y - i * .004 + .03, p.z + .18 - i * .12)); const curve = new THREE.CatmullRomCurve3(pts); const tm = new THREE.Mesh(new THREE.TubeGeometry(curve, 80, .035, 5, false), new THREE.MeshStandardMaterial({ color: 0x4d5560, roughness: .9 })); scene.add(tm); }   // serpentinveien
    // snøfall og nordlys
    const nS = hiQ ? 2600 : 1200, sg = new THREE.BufferGeometry(), sOff = new Float32Array(nS * 3), sPos = new Float32Array(nS * 3); for (let i = 0; i < nS * 3; i++) sOff[i] = rnd() * 2 - 1; sg.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
    const snow = new THREE.Points(sg, new THREE.PointsMaterial({ map: dotTex, color: 0xffffff, size: .5, sizeAttenuation: true, transparent: true, opacity: .85, depthWrite: false, fog: false })); snow.frustumCulled = false; scene.add(snow);
    const aur = new THREE.Mesh(new THREE.PlaneGeometry(300, 46, 80, 1), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uT: { value: 0 } },
      vertexShader: 'varying vec2 vUv; uniform float uT; void main(){ vUv = uv; vec3 p = position; p.z += sin(p.x * .05 + uT * .3) * 8.; p.y += sin(p.x * .09 - uT * .2) * 3.; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.); }',
      fragmentShader: 'varying vec2 vUv; uniform float uT; void main(){ float r = .5 + .5 * sin(vUv.x * 26. + uT * .5 + sin(vUv.x * 9.) * 2.); float a = smoothstep(0., .12, vUv.y) * pow(1. - vUv.y, 1.6) * (.35 + .65 * r) * .55; vec3 c = mix(vec3(.2, 1., .55), vec3(.45, .3, 1.), smoothstep(.35, 1., vUv.y)); gl_FragColor = vec4(c * a, a); }' }));
    aur.position.set(WD / 2, 34, -125); aur.rotation.x = -.12; scene.add(aur);
    Object.assign(MAP3, { ok: true, mesh, renderer, scene, camera, sun, wMat, trees, houses, roofs, lights, snow, sOff, sPos, aur, WD, DD, hAt, ll2, beams: {}, tgt: new THREE.Vector3(WD / 2, SLAB, DD / 2), dist: 100 });
    return true;
  })().catch(e => { console.warn('map3d av:', e); return false; });
}
function map3Beams() {   // ingen glødende stråler lenger: bare en tynn linje under den valgte nålen
  const M = MAP3; for (const k in M.beams) M.scene.remove(M.beams[k]); M.beams = {};
  for (const c of COURSE_MAP) { if (!c.ll) continue; const p = M.ll2(c.ll); c._p = p;
    const m = new THREE.Mesh(new THREE.CylinderGeometry(.018, .018, 1.3, 6), new THREE.MeshBasicMaterial({ color: 0xffd19a, transparent: true, opacity: .0, depthWrite: false }));
    m.position.set(p.x, p.y + .65, p.z); M.scene.add(m); M.beams[c.id] = m; }
}
function map3Overview() {
  const M = MAP3, ps = COURSE_MAP.filter(c => c.ll).map(c => M.ll2(c.ll)); let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  ps.forEach(p => { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); });
  const w = Math.max(30, x1 - x0 + 16), d = Math.max(30, z1 - z0 + 16), asp = $('mapStage').clientWidth / Math.max(1, $('mapStage').clientHeight), th = Math.tan(MAP3.fov * Math.PI / 360);
  const dist = Math.max(d / 2 / th * Math.cos(.45) * 1.12, w / 2 / (th * asp) * 1.25);
  M.over = { x: (x0 + x1) / 2, z: (z0 + z1) / 2, dist: Math.min(dist, 175) };
  return M.over;
}
function map3Fly(goal) { const M = MAP3; if (!M.ok) return; M.goal = goal; M.vel.x = M.vel.z = 0; if (calmMotion()) { M.tgt.set(goal.x, M.SLAB, goal.z); M.dist = goal.dist; } }
function map3FlyTo(c) { if (!MAP3.ok || !c._p) return; map3Fly({ x: c._p.x, z: c._p.z + 1.5, dist: 26 }); }
function map3Enter() {
  const M = MAP3; if (!M.ok || !mapOpen()) return;
  $('map').classList.add('m3d'); for (const id of ['mapGL', 'mapOver', 'mapCred']) $(id).hidden = false;
  map3Resize(); map3Beams(); const ov = map3Overview();
  if (calmMotion()) { M.tgt.set(ov.x, M.SLAB, ov.z); M.dist = ov.dist; } else { M.tgt.set(ov.x, M.SLAB, ov.z + 10); M.dist = ov.dist * 1.7; M.goal = ov; }
  document.querySelectorAll('#mapPins .pin').forEach(b => b.style.cssText = 'font-size:inherit');
  if (!M.raf) { M.last = performance.now(); M.raf = requestAnimationFrame(map3Frame); }
}
function map3Resize() { const M = MAP3, st = $('mapStage'); if (!M.ok) return; const w = st.clientWidth, h = st.clientHeight; if (w < 2) return; M.renderer.setSize(w, h, false); M.camera.aspect = w / h; M.camera.updateProjectionMatrix(); M.w = w; M.h = h; }
const _m3v = new THREE.Vector3();
function map3Frame(now) {
  const M = MAP3; M.raf = 0; if (!mapOpen() || !M.ok) return; M.raf = requestAnimationFrame(map3Frame); const mat_ = M.mesh.material;
  const dt = Math.min(.1, (now - M.last) / 1000); M.last = now;
  if (M.goal) { const k = calmMotion() ? 1 : 1 - Math.exp(-dt * 3.0), g = M.goal; M.tgt.x += (g.x - M.tgt.x) * k; M.tgt.z += (g.z - M.tgt.z) * k; M.dist += (g.dist - M.dist) * k; if (Math.abs(g.x - M.tgt.x) + Math.abs(g.z - M.tgt.z) + Math.abs(g.dist - M.dist) < .05) M.goal = null; }
  else if (!M.drag && (M.vel.x || M.vel.z)) { M.tgt.x += M.vel.x * dt; M.tgt.z += M.vel.z * dt; const f = Math.exp(-dt * 4.2); M.vel.x *= f; M.vel.z *= f; if (Math.abs(M.vel.x) + Math.abs(M.vel.z) < .05) M.vel.x = M.vel.z = 0; }   // treghet
  const ov = M.over || map3Overview(); M.dist = Math.max(9, Math.min(ov.dist * 1.35, M.dist)); M.tgt.x = Math.max(0, Math.min(M.WD, M.tgt.x)); M.tgt.z = Math.max(0, Math.min(M.DD, M.tgt.z));
  const cam = M.camera, d = M.dist, t = M.tilt, cy = Math.cos(M.yaw), sy = Math.sin(M.yaw), hz = d * Math.cos(t);
  cam.position.set(M.tgt.x + sy * hz, M.SLAB + d * Math.sin(t), M.tgt.z + cy * hz); cam.lookAt(M.tgt.x, M.SLAB, M.tgt.z);
  const sun = M.sun, hs = Math.max(10, Math.min(95, d * .85)); sun.target.position.copy(M.tgt); sun.position.set(M.tgt.x - 62, 74, M.tgt.z - 40);
  const sc = sun.shadow.camera; if (sc.right !== hs) { sc.left = -hs; sc.right = hs; sc.top = hs; sc.bottom = -hs; sc.near = 5; sc.far = 220; sc.updateProjectionMatrix(); }
  const tt = now / 1000; M.wMat.uniforms.uT.value = calmMotion() ? 0 : tt;
  mat_.bumpScale = d > 70 ? .2 : d > 40 ? .9 : 2.4; M.trees.visible = d < 80; M.aur.material.uniforms.uT.value = tt; M.lights.material.size = Math.max(.14, Math.min(.5, d * .0035));
  { const R = Math.max(14, Math.min(90, d * .75)), so = M.sOff, sp = M.sPos, calm = calmMotion(); M.snow.visible = !calm; M.snow.material.size = R * .012 + .05; if (!calm) for (let i = 0; i < so.length; i += 3) { so[i + 1] -= dt * .09; so[i] += Math.sin(tt * .7 + i) * dt * .004; if (so[i + 1] < -1) so[i + 1] += 2; sp[i] = M.tgt.x + so[i] * R; sp[i + 1] = M.SLAB + (so[i + 1] * .5 + .5) * R * .6; sp[i + 2] = M.tgt.z + so[i + 2] * R; } M.snow.geometry.attributes.position.needsUpdate = true; }
  for (const id in M.beams) M.beams[id].material.opacity = id === MAP.sel ? .35 + .1 * Math.sin(tt * 3) : 0;
  M.renderer.render(M.scene, cam);
  document.querySelectorAll('#mapPins .pin').forEach(b => {
    const c = COURSE_MAP.find(c => c.id === b.dataset.id); if (!c || !c._p) return;
    _m3v.copy(c._p); _m3v.y += .25; _m3v.project(cam); const sx = (_m3v.x * .5 + .5) * M.w + (c.off ? c.off[0] : 0), sy2 = (-_m3v.y * .5 + .5) * M.h + (c.off ? c.off[1] : 0);
    c._sx = sx; c._sy = sy2; b.style.transform = `translate(${sx.toFixed(1)}px,${sy2.toFixed(1)}px)`; b.style.zIndex = b.dataset.id === MAP.sel ? 3 : 1; b.style.visibility = _m3v.z < 1 && sx > -40 && sx < M.w + 40 && sy2 > -40 && sy2 < M.h + 40 ? '' : 'hidden';
  });
}
(function map3Input() {
  const cv = $('mapGL'), ptr = new Map(); let lastD = 0, lastT = 0, mode = 'pan';
  cv.addEventListener('contextmenu', e => e.preventDefault());
  cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]); const M = MAP3; M.goal = null; M.vel.x = M.vel.z = 0; M.drag = true; lastD = 0; lastT = performance.now(); mode = e.button === 2 || e.shiftKey ? 'orbit' : 'pan'; });
  cv.addEventListener('pointermove', e => {
    const M = MAP3, p = ptr.get(e.pointerId); if (!p || !M.ok) return; const now = performance.now(), dtm = Math.max(1, now - lastT) / 1000; lastT = now;
    if (ptr.size === 1) {
      const dx = e.clientX - p[0], dy = e.clientY - p[1];
      if (mode === 'orbit') { M.yaw = Math.max(-1.2, Math.min(1.2, M.yaw - dx * .006)); M.tilt = Math.max(.5, Math.min(1.25, M.tilt + dy * .004)); }
      else { const k = 2 * M.dist * Math.tan(M.fov * Math.PI / 360) / M.h, cy = Math.cos(M.yaw), sy = Math.sin(M.yaw), ux = -dx * k, uz = -dy * k / Math.sin(M.tilt), wx = ux * cy + uz * sy, wz = -ux * sy + uz * cy;
        M.tgt.x += wx; M.tgt.z += wz; M.vel.x = M.vel.x * .6 + wx / dtm * .4; M.vel.z = M.vel.z * .6 + wz / dtm * .4; }
    }
    ptr.set(e.pointerId, [e.clientX, e.clientY]);
    if (ptr.size === 2) { const [a, b] = [...ptr.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (lastD) M.dist *= lastD / d; lastD = d; M.vel.x = M.vel.z = 0; }
  });
  const up = e => { ptr.delete(e.pointerId); lastD = 0; if (!ptr.size) { MAP3.drag = false; if (performance.now() - lastT > 90) MAP3.vel.x = MAP3.vel.z = 0; } };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', e => { if (!MAP3.ok) return; e.preventDefault(); MAP3.goal = null; MAP3.dist *= Math.exp(e.deltaY * .0012); }, { passive: false });
  $('mapOver').onclick = () => { if (MAP3.ok) { MAP3.yaw = 0; MAP3.tilt = .8; map3Fly(map3Overview()); } };
})();
function mapLayout() {
  const wrap = $('mapWrap'), st = $('mapStage'); if (!wrap || !mapOpen()) return;
  if (MAP3.ok && $('map').classList.contains('m3d')) { st.style.fontSize = '13px'; map3Resize(); return; }
  const W = wrap.clientWidth, H = wrap.clientHeight, ar = 600 / 860;
  let h = Math.min(H, W / ar); h = Math.max(h, Math.min(560, W / ar)); const w = h * ar;
  st.style.width = w + 'px'; st.style.height = h + 'px';
  st.style.fontSize = Math.max(11, Math.min(14, w / 40)) + 'px';
}
function mapRender() {
  const sc = medalScore(), seen = mapSeen();
  $('mapScore').innerHTML = `<i></i>${sc}<span class="sr" style="position:absolute;left:-9999px"> medaljepoeng</span>`;
  $('mapScore').title = 'Medaljer: gull 3, sølv 2, bronse 1';
  $('mapPins').innerHTML = COURSE_MAP.map((c, i) => {
    const open = mapUnlocked(c), m = medalOf(c.id);
    return `<button class="pin${open ? '' : ' locked'}${MAP.sel === c.id ? ' sel' : ''}" data-id="${c.id}" data-side="${c.side || 'r'}" style="left:${c.x / 6}%;top:${c.y / 8.6}%;font-size:inherit" aria-label="${c.name}${open ? '' : ', låst'}${m ? ', ' + MEDAL[m - 1] + 'medalje' : ''}">` +
      `<span class="dot"><svg viewBox="0 0 22 22" aria-hidden="true"><path d="M7 10 V8 a4 4 0 0 1 8 0 V10 M6 10 h10 v8 H6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg></span>` +
      `<span class="lab">${c.name}${m ? `<i class="mdl m${m}"></i>` : ''}</span></button>`;
  }).join('');
  mapCard(); if (MAP3.ok && $('map').classList.contains('m3d')) { map3Beams(); document.querySelectorAll('#mapPins .pin').forEach(b => b.style.cssText = 'font-size:inherit'); }
}
function mapCard() {   // kortstokken: ett kort per bane, sveip sidelengs
  const el = $('mapDeck');
  const cur = COURSE_MAP.findIndex(c => c.id === MAP.sel);
  const cards = COURSE_MAP.map((c, i) => {
    const open = mapUnlocked(c), m = medalOf(c.id), prev = mapPrev(c);
    const stat = open ? [mapRecord(c), c.medal ? (m ? MEDAL[m - 1] + 'medalje' : 'Topp 3 gir medalje') : ''].filter(Boolean).join(' · ')
      : (prev ? `Klar ${prev.name}${prev.medal ? ' (topp 3)' : ''} først` : '');
    return `<article class="dcard${open ? '' : ' locked'}${m ? ' m' + m : ''}${c.id === MAP.sel ? ' on' : ''}" data-id="${c.id}" data-i="${i}" aria-label="${c.name}${open ? '' : ', låst'}">` +
      `<div class="dtop"><span class="dnum">Bane ${i + 1}</span>${m ? `<i class="mdl m${m}" title="${MEDAL[m - 1]}medalje"></i>` : ''}</div>` +
      `<div class="dthumb"><svg viewBox="0 0 48 48" aria-hidden="true">${MAP_ICONS[c.icon] || ''}</svg><svg class="dlock" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9h-13z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg></div>` +
      `<h3>${c.name}</h3><p class="sub">${c.place}</p><p class="blurb">${c.blurb}</p><p class="mstat${open ? '' : ' need'}">${stat}</p>` +
      `<button class="cta go" data-act="go"${open ? '' : ' disabled'}>${open ? 'Start' : 'Låst'}</button>` +
      (open && c.cfg && mpAvail() ? '<button class="ghost go mpgo" data-act="mp">Kjør mot andre</button>' : '') + `</article>`;
  }).join('');
  const trail = COURSE_MAP.map((c, i) => `<i class="${mapCleared(c) ? 'done' : mapUnlocked(c) ? 'open' : ''}${i === cur ? ' cur' : ''}"></i>`).join('');
  el.innerHTML = `<div class="deckTrail" aria-hidden="true">${trail}</div><div class="deckTrack" role="group" aria-label="Velg bane. Sveip sidelengs.">${cards}</div>`;
  mapDeckBind(); mapDeckTo(MAP.sel, true); mapDeckFx();
}
function mapDeckTo(id, instant) {   // sentrer kortet; MAP.target hindrer at sveipet selv velger banene på veien
  const tr = document.querySelector('#mapDeck .deckTrack'), cd = tr && tr.querySelector(`.dcard[data-id="${id}"]`); if (!cd) return;
  const left = cd.offsetLeft + cd.offsetWidth / 2 - tr.clientWidth / 2;
  if (Math.abs(tr.scrollLeft - left) < 2) { MAP.target = null; return; }
  MAP.target = instant ? null : id;
  tr.scrollTo({ left, behavior: instant || calmMotion() ? 'auto' : 'smooth' });
  if (instant || calmMotion()) { MAP.target = null; mapDeckFx(); }
}
function mapDeckFx() {   // kortene vipper og dimmes etter avstand fra midten
  const tr = document.querySelector('#mapDeck .deckTrack'); if (!tr) return null;
  const mid = tr.scrollLeft + tr.clientWidth / 2; let best = null, bd = 1e9; const calm = calmMotion();
  for (const cd of tr.children) {
    const d = (cd.offsetLeft + cd.offsetWidth / 2 - mid) / (cd.offsetWidth + 12), ad = Math.min(1.6, Math.abs(d));
    if (Math.abs(d) < bd) { bd = Math.abs(d); best = cd; }
    cd.style.transform = calm ? '' : `scale(${(1 - ad * .1).toFixed(3)}) rotateY(${(-d * 16).toFixed(1)}deg)`;
    cd.style.opacity = (1 - Math.min(.55, ad * .32)).toFixed(2);
  }
  return best;
}
function mapDeckBind() {
  const tr = document.querySelector('#mapDeck .deckTrack'); if (!tr) return;
  let raf = 0, tm = 0;
  tr.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0; const b = mapDeckFx(); if (!b) return;
      if (MAP.target) { if (b.dataset.id === MAP.target) MAP.target = null; return; }
      clearTimeout(tm);
      tm = setTimeout(() => { if (b.dataset.id !== MAP.sel && mapOpen()) { try { sfx('slip'); buzz(8); } catch (e) {} mapSelect(b.dataset.id, false, true); } }, 70);
    });
  }, { passive: true });
  tr.addEventListener('click', e => {
    const cd = e.target.closest('.dcard'); if (!cd) return; const c = COURSE_MAP.find(c => c.id === cd.dataset.id), act = e.target.closest('button');
    if (c.id !== MAP.sel) { mapSelect(c.id); return; }
    if (act && act.dataset.act === 'go') mapStart(c); else if (act && act.dataset.act === 'mp') mpOpen(c.id);
  });
}
function mapSelect(id, focus, fromDeck) {
  MAP.sel = id; store.set('sj_map_last', id); if (MAP3.ok) map3FlyTo(COURSE_MAP.find(c => c.id === id) || {});
  document.querySelectorAll('#mapPins .pin').forEach(b => { b.classList.toggle('sel', b.dataset.id === id); if (focus && b.dataset.id === id) b.focus({ preventScroll: false }); });
  const ix = COURSE_MAP.findIndex(c => c.id === id);
  document.querySelectorAll('#mapDeck .deckTrail i').forEach((t, i) => t.classList.toggle('cur', i === ix));
  document.querySelectorAll('#mapDeck .dcard').forEach(d => d.classList.toggle('on', d.dataset.id === id));
  if (!fromDeck) mapDeckTo(id);
}
function mapToast(t) { const el = $('mapToast'); el.textContent = t; el.classList.add('on'); clearTimeout(MAP.timer); MAP.timer = setTimeout(() => el.classList.remove('on'), 2600); }
function mapUnlockShow() {   // første gang kartet vises etter at noe er åpnet: nålen tennes
  if (store.get('sj_map_seen', null) === null) store.set('sj_map_seen', COURSE_MAP.filter(mapUnlocked).map(c => c.id));
  const seen = mapSeen(), fresh = COURSE_MAP.filter(c => mapUnlocked(c) && !seen.includes(c.id));
  if (!fresh.length) return;
  store.set('sj_map_seen', seen.concat(fresh.map(c => c.id)));
  const calm = calmMotion();
  fresh.forEach((c, i) => setTimeout(() => {
    if (!mapOpen()) return;
    const b = document.querySelector(`#mapPins .pin[data-id="${c.id}"]`);
    if (b) { b.classList.remove('locked'); if (!calm) { b.classList.add('unlock'); setTimeout(() => b.classList.remove('unlock'), 1500); } b.setAttribute('aria-label', c.name + ', åpnet'); }
    const cd = document.querySelector(`#mapDeck .dcard[data-id="${c.id}"]`);
    if (cd) { cd.classList.remove('locked'); const g = cd.querySelector('.go'); if (g) { g.disabled = false; g.textContent = 'Start'; } if (!calm) { cd.classList.add('unlockfx'); setTimeout(() => cd.classList.remove('unlockfx'), 1800); } }
    mapSelect(c.id); mapToast('Ny bane åpnet: ' + c.name); try { sfx('wave'); buzz([20, 30, 40]); } catch (e) {}
  }, (calm ? 250 : 700) + i * 1700));
  // nålene vises låst til animasjonen når dem
  fresh.forEach(c => { const b = document.querySelector(`#mapPins .pin[data-id="${c.id}"]`); if (b) b.classList.add('locked'); const cd = document.querySelector(`#mapDeck .dcard[data-id="${c.id}"]`); if (cd) { cd.classList.add('locked'); const g = cd.querySelector('.go'); if (g) { g.disabled = true; g.textContent = 'Låst'; } } });
}
function openMap() {
  if (state !== 'title' || PICK) return; auInit();
  MAP.ret = false;
  if (!MAP.sel || !COURSE_MAP.some(c => c.id === MAP.sel)) MAP.sel = store.get('sj_map_last', 'park');
  if (!COURSE_MAP.some(c => c.id === MAP.sel && mapUnlocked(c))) MAP.sel = 'park';
  show('menu', false); show('title', false); show('map', true); mapLayout(); mapRender(); mapLayout();
  map3Init().then(ok => { if (ok && mapOpen()) map3Enter(); });
  mapUnlockShow();
  const b = document.querySelector(`#mapPins .pin[data-id="${MAP.sel}"]`); if (b) b.focus({ preventScroll: true });
}
function closeMap(toTitleScreen = true) { show('map', false); if (toTitleScreen && state === 'title') show('title', true); }
function mapStart(c) {
  if (!mapUnlocked(c)) { try { sfx('hit'); } catch (e) {} mapToast(mapPrev(c) ? `Klar ${mapPrev(c).name} først` : 'Låst'); return; }
  auInit(); MAP.ret = true;
  Promise.resolve(c.prep && c.prep()).catch(() => {}).then(() => { if (state !== 'title' || !mapOpen()) return; closeMap(true); cinematicStart(() => c.start()); });
}
function mapKey(e) {
  if (!mapOpen()) return;
  if (e.code === 'Escape') { closeMap(true); e.preventDefault(); e.stopImmediatePropagation(); return; }
  const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.code];
  if (step && !e.altKey && !e.metaKey && !e.ctrlKey) {
    const i = COURSE_MAP.findIndex(c => c.id === MAP.sel), n = COURSE_MAP[Math.max(0, Math.min(COURSE_MAP.length - 1, i + step))];
    if (n && n.id !== MAP.sel) mapSelect(n.id, true); e.preventDefault(); e.stopImmediatePropagation(); return;
  }
  if (e.code === 'Enter' || e.code === 'Space') { e.stopImmediatePropagation(); }   // knappen tar selve klikket
}
$('mapPins').addEventListener('click', e => { const b = e.target.closest('.pin'); if (!b) return; const c = COURSE_MAP.find(c => c.id === b.dataset.id); if (MAP.sel === c.id) mapStart(c); else mapSelect(c.id); });   // første trykk velger, andre starter
$('mapBack').onclick = () => closeMap(true);
addEventListener('keydown', mapKey, true);
addEventListener('resize', mapLayout);
if (window.ResizeObserver) new ResizeObserver(mapLayout).observe($('mapWrap'));
window.__map = { COURSE_MAP, openMap, closeMap, medalScore, medalOf, mapUnlocked, unlockAll: (on = true) => { store.set('sj_unlock_all', on ? 1 : 0); if (mapOpen()) mapRender(); } };
function startDay(n) {
  const day = (window.SJ_DAYS || [])[n - 1]; if (!day || !calOpen(n)) return;
  show('calendar', false);
  if (calReturnLv === null) calReturnLv = LV.id;
  setCourse(day); if (LV.id !== day.lv) switchLevel(day.lv);
  startGame(false, 'race');
}
function leaveCourse() {   // back to the standard course, and to the hill that was chosen on the title screen
  setCourse(null);
  if (calReturnLv !== null) { if (LV.id !== calReturnLv) switchLevel(calReturnLv); calReturnLv = null; }
}

/* ---- short tips: one at a time, each shown once, when it is useful ---- */
const TIPS = [
  { id: 'styr', when: () => RC.count <= 0, text: () => isTouch ? 'Sving med <b>venstre tommel</b>. Jo lenger ut du drar, jo skarpere sving.' : '<b>← →</b> vrir kjelken, og den holder retningen. <b>↑</b> hopper.' },
  { id: 'port', when: () => nearbyChunks(P.z - 25).some(c => c.gates.some(g => !g.done && P.z - g.z > 8 && P.z - g.z < 45)), text: () => RACE ? 'Kjør <b>mellom stengene</b>. Det gir fart – bom sakker deg.' : 'Kjør <b>mellom stengene</b>. Flere på rad gir mer poeng.' },
  { id: 'fart', when: () => (G.runT || 0) > 9, text: () => (isTouch ? 'Hold <b>FART</b>' : 'Hold <b>↓</b>') + ' på rette strekk. Raskere, men tregere sving.' },
  { id: 'luft', when: () => P.air && P.airT > .1, text: () => isTouch ? 'I lufta blir hoppknappen <b>360</b> og FART blir <b>SALTO</b>.' : 'I lufta: <b>mellomrom</b> = 360, <b>↓</b> = salto.' },
  { id: 'land', when: () => !P.air && (G.hops || 0) > 0 && (G.runT || 0) > 14, text: () => '<b>Rett opp</b> før du lander. En ren landing gir fart.' },
  { id: 'kast', when: () => G.balls > 0 && !P.air && (fight.thieves.length > 0 || (RACE && RC.rivals.some(r => P.z - r.z > 4 && P.z - r.z < 30))), text: () => (isTouch ? 'Trykk <b>KAST</b>' : 'Trykk <b>mellomrom</b>') + ' for å kaste snøball. Sekkene i løypa gir deg flere.' },
  { id: 'boost', when: () => G.turbo >= SPEEDY.boostMin, text: () => 'Boosten er klar! ' + (isTouch ? 'Trykk <b>BOOST</b>' : 'Trykk <b>X</b>') + ' når du vil bruke den.' },
  { id: 'sug', when: () => RACE && RC.rivals.some(r => P.z - r.z > 5 && P.z - r.z < 28), text: () => 'Legg deg <b>rett bak</b> en kjelke. Dragsuget gir fart og fyller boosten.' },
  { id: 'heng', when: () => { const t = (-P.z) % HENG.every; return hasDrop(-P.z) && t > HENG.lip - 40 && t < HENG.lip - 8; }, text: () => '<b>Heng!</b> Brattbakken er rask. Land rett for å beholde farten.' },
];
let tipSeen = store.get('sj_tips', {}), tipT = 0, tipGap = 1.2;
function hideTip() { tipT = 0; $('tip').classList.remove('on'); }
function updatePadLabels() {   // the buttons say what they will do right now
  const air = FREE && state === 'play' && P.air && P.airT > .08;
  if (air !== hudCache.air) { hudCache.air = air; $('jumpBtn').classList.toggle('air', air); $('tuckBtn').textContent = air ? 'SALTO' : 'FART'; }
}
function updateTips(dt) {
  if (isTouch) { updatePadLabels(); return; }   // phones get no tip boxes
  if (!FREE || state !== 'play' || (RACE && RC.done)) { if (tipT > 0) hideTip(); return; }
  if (RACE && RC.count > 0) return;
  if (tipT > 0) { tipT -= dt; if (tipT <= 0) { hideTip(); tipGap = 2.5; } return; }
  if ((tipGap -= dt) > 0 || $('banner').classList.contains('on') || $('ctlHint').classList.contains('on')) return;   // never on top of a banner, nor with the key hint (they share the bottom slot)
  for (const t of TIPS) if (!tipSeen[t.id] && t.when()) { tipSeen[t.id] = 1; store.set('sj_tips', tipSeen); $('tip').innerHTML = t.text(); $('tip').classList.add('on'); tipT = 4.2; break; }
}
function renderHeroPick() {   // the button on the title screen
  const chosen = HERO.want || heroSaved(), list = heroList(), me = list.find(h => h.id === chosen) || list[0];
  $('heroBtn').style.display = list.length ? '' : 'none';
  if (!me) return;
  $('heroPic').src = me.thumb; $('heroLabel').textContent = 'Spiller: ' + me.name;
}
function pickHero(id) { store.set('sj_hero', id); const done = switchHero(id); renderHeroPick(); return done; }

/* ---- choosing a player, out on the hill: everyone is under way, the one you look at pulls up in front ---- */
const PICK_COURSE = { len: 1600, parts: ['vidda'], bumps: 0, mounds: 0, drop: [50, 0], ai: 0, mood: 'valg', n: 0 };   // gentle ground: no drops under the camera
const calmQuery = matchMedia('(prefers-reduced-motion: reduce)');
const calmMotion = () => calmQuery.matches || !!(GFX && GFX.C && GFX.C.s.shake === 0);
const chooser3d = { riders: [], focus: 0, t: 0, from: null, down: null };
function makePickers() {
  chooser3d.riders = heroList().map((h, i) => {
    const root = new THREE.Group(), lean = new THREE.Group(); root.add(lean); scene.add(root); root.visible = false;
    const blob = new THREE.Mesh(blobGeo, blobMat); blob.scale.set(1.3, 1, 2.2); blob.visible = false; scene.add(blob);
    return { id: h.id, name: h.name, root, lean, blob, trail: new Trail([-.31, .31], .055, 90), u: 0, z: 0, h: 0, v: 14, dz: 0, du: 0, hop: 0, hv: 0, ph: i * 2.1, body: null, pivot: null, seat: .3, fine: false };
  });
}
function dressPicker(r) {   // the light model at once, the detailed one as soon as it has arrived
  const wear = (p, fine) => {
    if (r.fine && !fine) return;
    r.fine = fine; r.lean.clear();
    const sled = new THREE.Mesh(p.sled.geometry, p.sled.material), body = new THREE.Mesh(p.body.geometry, p.body.material), pivot = new THREE.Group();
    r.seat = p.seat + .015; pivot.position.set(0, r.seat, HERO.hip); body.position.set(0, -r.seat, -HERO.hip); pivot.add(body);
    for (const m of [sled, body]) m.castShadow = m.receiveShadow = true;
    r.lean.add(sled, pivot); r.pivot = pivot; r.body = body; if (PICK) pickLight(r);
  };
  if (r.asked) return; r.asked = true;
  const retry = e => { r.asked = false; console.warn('[hero] chooser', r.id, e); };
  heroParts(r.id, true).then(p => wear(p, false)).catch(retry);
  heroParts(r.id, false).then(p => wear(p, true)).catch(retry);
}
const PICK_GLOW = { rider: [.2, .145, .11], sled: [.08, .06, .048] };   // warm light in the faces without lighting up the snow
const pickLit = new Set();
function pickLight(r) {
  r.lean.traverse(m => { if (!m.isMesh || !m.material.emissive) return; const k = m.parent === r.lean ? PICK_GLOW.sled : PICK_GLOW.rider; m.material.emissive.setRGB(k[0], k[1], k[2]); pickLit.add(m.material); });
}
function pickLightOff() { for (const m of pickLit) m.emissive.setRGB(0, 0, 0); pickLit.clear(); }
function pickSlot(i) {   // 0 = in front of you; the others ride behind it, taking turns on each side, the next two further back
  const n = chooser3d.riders.length, portrait = camera.aspect < .8, k = (i - chooser3d.focus + n) % n;
  if (k === 0) return { du: 0, dz: 0 };
  const rel = k <= n / 2 ? k : k - n, ring = Math.min(2, Math.abs(rel));
  const right = rel > 0;   // on screen; the camera looks back up the hill, so -u is to the right
  const s = PICK_SEATS[pickShape(portrait)][(right ? 'right' : 'left') + ring];
  return { du: s[0], dz: s[1] };
}
// [sideways, behind] for the two seats on each side, nearest first. Tuned so that nobody covers anybody else on screen.
const PICK_SEATS = { tall: { right1: [-1.12, 1.15], left1: [1.18, 4.3], right2: [-1.8, 5.26], left2: [0, 4.19] },
  desk: { right1: [-2.28, 1.79], left1: [1.72, 1], right2: [-5.05, 2.72], left2: [3.14, 3.71] },
  wide: { right1: [-2.05, 1.5], left1: [2.05, 1.5], right2: [-4.41, 2.5], left2: [3.52, 3.28] } };
const pickShape = portrait => portrait ? 'tall' : camera.aspect > 2 ? 'wide' : 'desk';   // standing phone, lying phone, computer or tablet
function pickUi() {
  const r = chooser3d.riders[chooser3d.focus]; if (!r) return;
  $('pickName').textContent = r.name;
  $('pickDots').innerHTML = chooser3d.riders.map((q, i) => `<i class="${i === chooser3d.focus ? 'on' : ''}"></i>`).join('');
}
function pickFocus(i) {
  const n = chooser3d.riders.length; i = ((i % n) + n) % n;
  if (i === chooser3d.focus) return;
  chooser3d.focus = i; pickUi(); sfx('pickup'); buzz(8);
  const r = chooser3d.riders[i];
  if (!calmMotion()) { r.hv = 3.6; fx.burst(wpos(r.u, r.z, .5), 26, 3.4, .7, .45, 1.8, [3, 2.2, .8]); }   // a happy little jump and a puff of gold
}
function openChooser() {
  if (PICK || state !== 'title' || !heroList().length) return;
  if (!chooser3d.riders.length) makePickers();
  show('title', false); ShopSnow.stop();
  chooser3d.from = LV.id;
  PICK = true; PICK_BEND = .12;   /* nearly straight: on a winding hill the riders at the back slide in behind the others */ setCourse(PICK_COURSE); if (LV.id !== 'park') switchLevel('park'); setFree(true);
  skyline.visible = cityGlow.visible = false;
  resetWorld(false); P.z = -260; P.speed = calmMotion() ? 6.5 : 14; ensureChunks(true); resetMountains(); camInit = true;
  chooser3d.focus = Math.max(0, chooser3d.riders.findIndex(r => r.id === (HERO.want || heroSaved())));
  chooser3d.t = 0;
  chooser3d.riders.forEach((r, i) => { const sl = pickSlot(i); r.du = sl.du; r.dz = sl.dz; r.u = sl.du; r.z = P.z + sl.dz; r.hop = r.hv = 0; r.trail.reset(); r.root.visible = r.blob.visible = true; dressPicker(r); pickLight(r); });
  show('chooser', true); pickUi();
}
function closeChooser(keep) {
  if (!PICK) return;
  const chosen = chooser3d.riders[chooser3d.focus];
  PICK = false; PICK_BEND = 1; show('chooser', false);
  chooser3d.riders.forEach(r => { r.root.visible = r.blob.visible = false; r.trail.reset(); });
  pickLightOff();
  if (keep && chosen) pickHero(chosen.id);
  setFree(false); leaveCourse(); if (LV.id !== chooser3d.from) switchLevel(chooser3d.from);
  cityGlow.visible = true; skyline.visible = true; if (GFX) sfxBackdrop();
  resetWorld(false); camInit = true; ShopSnow.start(); show('title', true);
}
function updatePick(dt) {
  if (!PICK) return;
  const C = chooser3d, calm = calmMotion(); C.t += dt;
  player.visible = false; pBlob.visible = false; playerTrail.reset(); P.lat = P.tLat = P.sv = 0;
  C.riders.forEach((r, i) => {
    const sl = pickSlot(i), front = i === C.focus, k = calm ? 8 : 3.2;
    r.du = damp(r.du, sl.du, k, dt); r.dz = damp(r.dz, sl.dz, k, dt);
    const weave = calm || front ? 0 : Math.sin(C.t * 1.15 + r.ph) * .2 + Math.sin(C.t * .47 + r.ph * 2) * .16;   // the one in front holds its place
    const prev = r.u; r.u = r.du + weave; r.z = P.z + r.dz + (calm || front ? 0 : Math.sin(C.t * .8 + r.ph * 3) * .22);
    if (r.hv || r.hop > 0) { r.hv -= 20 * dt; r.hop = Math.max(0, r.hop + r.hv * dt); if (!r.hop) { r.hv = 0; fx.burst(wpos(r.u, r.z, .1), 16, 2.6, .5, .4, 1.2); } }
    r.h = r.hop; r.v = P.speed;
    const latV = (r.u - prev) / Math.max(dt, 1e-4);
    placeOnPath(r.root, r.u, r.z, r.h, clamp(-Math.atan2(latV, 9), -.22, .22));
    r.lean.rotation.z = clamp(-latV * .1, -.16, .16);
    if (r.pivot) { r.pivot.rotation.set(0, 0, 0); r.pivot.position.y = r.seat; }   // rider and sled move as one: the model is cut just above the seat, any twist tears legs and reins
    wpos(r.u, r.z, .04, r.blob.position); r.blob.rotation.y = pathYaw(r.z);
    r.trail.push(r.u, r.z, r.h < .05, 0);
    if (r.h < .05) for (const side of [-1, 1]) if (Math.random() < dt * (calm ? 8 : 26)) { wpos(r.u + side * .34, r.z + .65, .06, _a); fx.emit(_a.x, _a.y, _a.z, side * rand(.4, 1.6), rand(.8, 2.4), rand(1.5, 4.5), rand(.35, .65), rand(.1, .22), .8); }
  });
}
const PICK_CAM = { tall: { dist: 6.19, side: .3, height: 3.43, look: 1.42, fov: 51 }, desk: { dist: 5.39, side: 2.0, height: 1.22, look: .97, fov: 40.6 }, wide: { dist: 5.8, side: 2.0, height: 1.2, look: .8, fov: 34 } };
const _pickMid = new THREE.Vector3();
function pickCamera(dt, portrait) {   // ahead of them, looking back up the hill at their faces; locked to the front spot
  const c = PICK_CAM[pickShape(portrait)];
  const dist = c.dist, side = c.side, height = c.height;   // the seats are laid out for exactly this view
  wpos(0, P.z, 0, _pickMid);   // fixed offsets from this point: the picture stays put while the hill rushes past
  const gy = gY(0, P.z);
  camPos.set(_pickMid.x + side, gy + height, _pickMid.z - dist); camInit = false;
  camLook.set(_pickMid.x, gy + c.look, _pickMid.z + .7);   // aimed a little low, so the riders sit clear of the buttons
}
const pickScreen = new THREE.Vector3();
function pickAt(x, y) {   // the rider nearest to where you tapped
  let best = -1, bd = 1e9;
  chooser3d.riders.forEach((r, i) => {
    pickScreen.copy(r.root.position); pickScreen.y += .75; pickScreen.project(camera);
    if (pickScreen.z > 1) return;
    const sx = (pickScreen.x + 1) / 2 * innerWidth, sy = (1 - pickScreen.y) / 2 * innerHeight, d = Math.hypot(x - sx, (y - sy) * .75);
    if (d < bd) { bd = d; best = i; }
  });
  return bd < Math.max(70, innerHeight * .13) ? best : -1;
}
canvas.addEventListener('pointerdown', e => { if (PICK) chooser3d.down = { id: e.pointerId, x: e.clientX, y: e.clientY }; });
canvas.addEventListener('pointerup', e => {
  const d = chooser3d.down; chooser3d.down = null;
  if (!PICK || !d || d.id !== e.pointerId) return;
  const dx = e.clientX - d.x, dy = e.clientY - d.y;
  if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) pickFocus(chooser3d.focus + (dx < 0 ? 1 : -1));
  else if (Math.hypot(dx, dy) < 14) { const i = pickAt(e.clientX, e.clientY); if (i >= 0) pickFocus(i); }
});
function laneTo(dir) {
  if (state !== 'play') return;
  // swipe queue: one swipe made during a lane change is remembered and done right after
  const nl = clamp(P.lane + dir, -1, 1);
  if (nl === P.lane) {
    const s = spSlotAt(-P.z);
    if (s && s.type === 'halfpipe' && spHpW(-P.z, s) > .8 && P.lane === dir && !P.air && P.climbT < 0 && !P.onRoof && !P.loop) {   // over the lip: a trick
      P.air = true; P.airT = 0; P.vh = SPX.hp.airV; P.manual = true; P.trick = dir; buzz(10); fx.burst(wpos(P.lat, P.z, .1), 14, 3, .5, .4, 1.2); return;
    }
    P.wipe = .35; buzz(6); return;
  }
  if (nl === 0 && !P.air && spH(0, P.z, false) - spH(P.lat, P.z, false) > 1.5) { P.wipe = .35; buzz(6); return; }   // down in the creek: the bridge is too high to reach
  P.lf0 = P.lat / laneW(P.z); P.ltT = 0;          // visual move starts from where the sled is now
  P.lane = nl; buzz(5);                           // the logical lane (and collisions) switch at once
  wpos(P.lat, P.z + .4, .1, _a); for (let k = 0; k < 8; k++) fx.emit(_a.x, _a.y, _a.z, -dir * rand(1, 4), rand(.5, 2), rand(1, 4), .4, rand(.15, .3), .8);
}
function duck() {
  if (state !== 'play' || P.rocketT > 0) return;
  if (FREE && P.air) { freeTrick('flip'); return; }
  if (P.air) { P.vh = Math.min(P.vh, -16); if (P.big) P.big.vh = Math.min(P.big.vh, -16); }       // slam down from a jump
  P.duck = PHYS.duckT; P.jumpBuf = 0; track('duck');
}
function jump() {
  if (state !== 'play' || P.rocketT > 0 || (RACE && (RC.count > 0 || RC.done))) return;
  if (P.air || P.ramp || P.climbT >= 0) { P.jumpBuf = PHYS.grace; return; }   // pressed a bit early: jump on landing
  P.duck = 0;
  P.air = true; P.airT = 0; P.vh = PHYS.jumpV; P.manual = true; track('jump'); buzz(6);
  fx.burst(wpos(P.lat, P.z, .1), 12, 2.2, .4, .35, 1);
}
function throwMega() {
  if (G.ammo < 3) { pop('For få snøballer!', wpos(P.lat, P.z - 2, 2), 'small blue'); return; }
  const it = megaPool.find(x => !x.used); if (!it) return;
  G.ammo -= 3; it.used = true; it.m.visible = true; P.throwAnim = .28; G.shake = Math.max(G.shake, .28); buzz(25);
  megas.push({ it, z: P.z - 1.4, lat: P.lat, vz: P.speed + 24, r: .8, life: 3.4, hit: new Set(), rot: 0 });
  pop('KJEMPESNØBALL!', wpos(P.lat, P.z - 3, 2.6), 'blue');
}
function updateMegas(dt) {
  for (let i = megas.length - 1; i >= 0; i--) {
    const m = megas[i]; m.life -= dt; m.z -= m.vz * dt; m.r = Math.min(1.6, m.r + dt * .4); m.rot -= dt * m.vz / m.r;
    let tg = null, bd = 60; for (const r of runners) { const dz = m.z - r.z; if (r.active && r.state === 'ride' && !m.hit.has(r) && dz > 0 && dz < bd) { bd = dz; tg = r; } }
    if (tg) m.lat += clamp(tg.lat - m.lat, -1, 1) * dt * 6;
    let dead = m.life <= 0;
    for (const r of runners) if (r.active && r.state === 'ride' && !m.hit.has(r) && Math.abs(m.z - r.z) < 1.7 && Math.abs(m.lat - r.lat) < m.r + .7) { m.hit.add(r); hitRunner(r, { lat: m.lat }, 2); track('mega'); G.shake = Math.max(G.shake, .3); }
    for (const pn of pins) if (pn.state === 'stand' && Math.abs(m.z - pn.z) < 1.4 && Math.abs(m.lat - pn.u) < m.r + .5) { bowlPin(pn, false, true); track('mega'); }
    for (let j = crates.length - 1; j >= 0; j--) { const c = crates[j]; if (Math.abs(m.z - c.z) < 1.3 && Math.abs(m.lat - c.u) < m.r + .4) { addScore(40, wpos(c.u, c.z, .6), 'KNUST!', 'blue'); c.it.used = false; c.it.m.visible = false; crates.splice(j, 1); } }
    for (const c of nearbyChunks(m.z)) for (const o of c.colliders) if (o.hgt > 1.2 && Math.abs(o.z - m.z) < o.r + .5 && Math.abs(o.u - m.lat) < o.r + m.r * .5) dead = true;
    const p = wpos(m.lat, m.z, m.r * .92, m.it.m.position); m.it.m.scale.setScalar(m.r); m.it.m.rotation.set(m.rot, pathYaw(m.z), 0, 'YXZ');
    if (Math.random() < .7) fx.emit(p.x + rand(-.5, .5), p.y - m.r * .7, p.z + .5, rand(-2, 2), rand(1, 3), rand(2, 6), .5, .3, .8);
    if (dead) { fx.burst(p, 50, 6, .9, .8, 3); m.it.used = false; m.it.m.visible = false; megas.splice(i, 1); }
  }
}
const _cv = new THREE.Vector3(), _cq = new THREE.Quaternion(), _ce = new THREE.Euler(), _cs = new THREE.Vector3(1, 1, 1), _cmx = new THREE.Matrix4();
function updateCoins(dt) {
  const mag = P.magT > 0 ? 9 : G.turboT > 0 ? 7 : (SAVE.upg.magnet ? 1.6 + SAVE.upg.magnet * .9 : 0);
  for (let i = coins.length - 1; i >= 0; i--) {
    const c = coins[i], dz = c.z - P.z, du = c.u - P.lat;
    if (state === 'play') {
      if (mag && Math.abs(dz) < mag * 1.4 + 1 && Math.abs(du) < mag) { const k = Math.min(1, dt * 9); c.u -= du * k; c.z -= (dz + .2) * Math.min(1, dt * 7); c.h += (P.h - c.h) * k; }
      if (Math.abs(dz) < 1.35 && Math.abs(du) < 1.2 && Math.abs(c.h - P.h) < 1.5) {
        coins.splice(i, 1); G.gifts++; G.score += 10 * SAVE.lvl * G.zm; addTurbo(.022); track('gifts'); buzz(4); sfx('gave');
        const p = wpos(c.u, c.z, c.h + .6); for (let k = 0; k < 5; k++) fx.emit(p.x, p.y, p.z, rand(-1.5, 1.5), rand(1, 3), rand(-1.5, 1.5), .4, .14, 1, 2.6, 1.9, .6);
        continue;
      }
    }
    if (dz > 12) coins.splice(i, 1);
  }
  const n = Math.min(COINN, coins.length);
  for (let i = 0; i < n; i++) {
    const c = coins[i]; wpos(c.u, c.z, c.h + .6 + Math.sin(G.T * 3 + c.ph) * .1, _cv);
    _cmx.compose(_cv, _cq.setFromEuler(_ce.set(0, G.T * 2.6 + c.ph, .2)), _cs); coinMesh.setMatrixAt(i, _cmx);
  }
  coinMesh.count = n; coinMesh.instanceMatrix.needsUpdate = true;
}
const hpEls = runners.map(() => { const el = document.createElement('div'); el.className = 'hpp'; el.style.display = 'none'; $('pops').appendChild(el); return { el, key: '' }; });
function updateHp() {
  const W = innerWidth, H = innerHeight;
  runners.forEach((r, i) => {
    const h = hpEls[i], gap = P.z - r.z, on = state === 'play' && r.active && r.state === 'ride' && gap > 1 && gap < 60;
    if (!on) { if (h.key !== 'x') { h.el.style.display = 'none'; h.key = 'x'; } return; }
    const key = r.hp + '/' + r.maxHp + (r.boss ? 'b' : '');
    if (h.key !== key) { h.key = key; h.el.style.display = 'flex'; h.el.className = 'hpp' + (r.boss ? ' boss' : ''); let s = ''; for (let k = 0; k < r.maxHp; k++) s += `<i class="${k < r.hp ? '' : 'off'}"></i>`; h.el.innerHTML = s; }
    wpos(r.lat, r.z, (r.boss ? 3.3 : 2.25), _cv).project(camera);
    h.el.style.transform = `translate(${(_cv.x * .5 + .5) * W}px,${(-_cv.y * .5 + .5) * H}px) translate(-50%,-50%)`;
  });
}
function nearMiss(word, pts) { G.lastNear = word; addScore(pts, wpos(P.lat, P.z - 2.5, 2.3), word, 'blue'); addTurbo(.09); track('near'); }
function hitRunner(r, sb, dmg = 1) {
  r.hp -= dmg; addTurbo(.06 * dmg); G.shake = Math.max(G.shake, .16); r.wob = 1; r.flash = .15; if (!CTRL.lanes) r.dodge += (sb.lat < r.lat ? 1 : -1) * 1.5;
  const p = wpos(r.lat, r.z, 1.5);
  fx.burst(p, 18, 3.5, .6, .45, 1.5); if (GFX) GFX.hit(p, 14);
  sfx('hit'); buzz(15);
  G.slowT = .06; G.slowV = .15;
  const top = P.onRoof || P.h >= PHYS.ROOF_HEIGHT - .3;      // thrown from a roof: double points
  if (r.hp <= 0) return top ? koRunner(r, 'FRA OVEN!', 1000) : koRunner(r);
  addScore(top ? 120 : 60, p, top ? 'FRA OVEN!' : ['PANG!', 'SPLÆSJ!', 'BOM!', 'TREFF!'][(Math.random() * 4) | 0]);
  sfx('oof');
  if (Math.random() < .6) say(o => wpos(r.lat, r.z, 2.6, o), line('hurt'), 1.4, r);
}
function koRunner(r, word = 'K.O.!', base = 500) {
  if (r.state !== 'ride') return;
  r.state = 'ko'; G.ko++; addTurbo(.2); track('ko');
  const p = wpos(r.lat, r.z, 1.6);
  if (r.boss) { word = 'SJEF K.O.!'; base = 2000; track('boss'); spawnPickup('heart', clamp(r.lat, -5, 5), r.z - 10, 2, 0, 5); for (let k = 0; k < 14; k++) spawnCoin(clamp(r.lat + Math.sin(k) * 3, -6, 6), r.z - 4 - k * 1.6, 0); }
  let giftLane = null;
  if (CTRL.lanes) {
    const mine = clamp(Math.round(r.lat / laneW(r.z)), -1, 1);
    giftLane = [mine, 0, -1, 1].find(l => laneClear(l, r.z - 3, r.z - 36)) ?? null;
    if (giftLane !== null) for (let k = 0; k < 8; k++) { const z = r.z - 5 - k * 2.2; spawnCoin(laneU(giftLane, z), z, 0); }
  } else for (let k = 0; k < 8; k++) spawnCoin(clamp(r.lat + Math.sin(k * 1.3) * 2.2, -6.5, 6.5), r.z - 5 - k * 2.2, 0);
  addScore(base, p, word, 'gold'); sfx('yelp');
  sfx('ko'); buzz([30, 30, 60]); G.shake = .3; G.slowT = .3; G.slowV = .35;
  fx.burst(p, 40, 5, .9, .6, 3); if (GFX) GFX.impact(p, 1.1);
  // detach thief -> flying debris
  const pr = r.person.root;
  scene.attach(pr);
  const side = CTRL.lanes ? (r.lat >= 0 ? 1 : -1) : Math.random() < .5 ? -1 : 1;
  const edgeVl = CTRL.lanes ? (side * (laneW(r.z) * 1.5 + 1.8) - r.lat) / 1.05 : side * rand(2, 4);   // lane mode: land outside the lanes
  const d = { obj: pr, owner: r, stars: r.stars, u: r.lat, z: r.z, h: .5, vz: r.spd * .9, vl: edgeVl, vh: rand(9, 11), rx: rand(5, 8), rz: side * rand(2, 4), t: 0, kind: 'person',
    done: () => { r.inner.add(pr); pr.position.set(0, .36, .08); pr.rotation.set(0, 0, 0); r.stars.visible = false; } };
  debris.push(d);
  const hd = { obj: r.hat, owner: r, u: r.lat, z: r.z, h: 2.2, vz: r.spd * 1.05, vl: CTRL.lanes ? edgeVl * 1.2 : -side * rand(1, 3), vh: rand(13, 16), rx: rand(8, 14), rz: rand(-6, 6), t: 0, kind: 'hat', done: () => { r.hat.visible = false; } };
  r.hat.visible = true; debris.push(hd);
  say(o => wpos(d.u, d.z, d.stuck ? 2.4 : d.h + 2, o), line('ko'), 2.4, r);
  r.koT = 0; r.koSpin = side * rand(3, 6); r.koV = r.spd;
  // spill gifts
  if (CTRL.lanes) {
    if (giftLane !== null) for (let k = 0; k < 3; k++) { const z = r.z - 25 - k * 3.2; spawnPickup('gift', laneU(giftLane, z), z); }
    else { G.gifts += 15; track('gifts', 15); }
  } else for (let k = 0; k < 3; k++) spawnPickup('gift', clamp(r.lat + rand(-3, 3), -6.5, 6.5), r.z - 2 - k * 3.5, 2 + k * .5, 0, rand(3, 6));
}
function bowlPin(pn, byBall, noTrack) {
  addTurbo(.08); if (!byBall && !noTrack) track('pins');
  const p = wpos(pn.u, pn.z, 1.5);
  if (byBall) {
    pn.state = 'fall'; pn.fall = 0; pn.dir = 1;
    addScore(150, p, ['AU!', 'PLASK!', 'BOM!'][(Math.random() * 3) | 0]); sfx('hit'); fx.burst(p, 16, 3, .6, .45, 1.5); if (GFX) GFX.hit(p, 12);
  } else {
    pn.state = 'fly'; pn.t = 0; pn.spin = rand(8, 13);
    if (CTRL.lanes) { const side = Math.sign(pn.u - P.lat) || (Math.random() < .5 ? -1 : 1); pn.vz = P.speed * .85; pn.vh = rand(7, 9); pn.vl = side * rand(9, 11); }
    else { pn.vz = P.speed * 1.05 + 4; pn.vh = rand(9, 13); pn.vl = (pn.u > P.lat ? 1 : -1) * rand(3, 7); }
    addScore(250, p, ['STREIK!', 'KJEGLE!', 'BOWLING!'][(Math.random() * 3) | 0], 'gold'); sfx('strike'); buzz(25); G.shake = .2;
    fx.burst(wpos(pn.u, pn.z, .3), 30, 4.5, .8, .55, 3);
  }
  G.ko += 0;
}
/* ---- power-ups: one at a time ---- */
function startPower(type) {
  P.rocketT = 0; P.magT = 0;
  if (type === 'rocket') {
    P.rocketT = 6; P.air = false; P.vh = 0; P.duck = 0;
    // a line of gifts up in the air, switching lane now and then
    let l = P.lane;
    for (let k = 0; k < 34; k++) { const z = P.z - 24 - k * 4.4; if (k && k % 9 === 0) l = l === 0 ? (Math.random() < .5 ? -1 : 1) : 0; spawnCoin(laneU(l, z), z, 5.2); }
    pop('RAKETTKJELKE!', wpos(P.lat, P.z - 8, 4.5), 'gold'); G.shake = Math.max(G.shake, .25); buzz([20, 20, 40]);
  } else { P.magT = 10; pop('MAGNET!', wpos(P.lat, P.z - 4, 3), 'blue'); buzz(20); }
  sfx('pickup'); track('power');
}

/* ---- the chaser: the park keeper on a snowmobile. Far behind until you stumble. ---- */
const stumbleWin = () => PHYS.stumbleWin - 2 * (SAVE.upg.heart || 0);
const chaser = (() => {
  const root = new THREE.Group(), inner = new THREE.Group(); root.add(inner); scene.add(root);
  const boxes = new THREE.Mesh(merge([
    P_(new THREE.BoxGeometry(.95, .42, 2.0), 0x1f4a3a, 0, .44, .15),
    P_(new THREE.BoxGeometry(.86, .2, 1.0), 0x15161a, 0, .74, .5),
    P_(new THREE.BoxGeometry(.86, .34, .62), 0x1f4a3a, 0, .62, -.72, -.45),
    P_(new THREE.BoxGeometry(.72, .34, .04), 0x9fc3d8, 0, 1.0, -.52, -.38),
    P_(new THREE.BoxGeometry(.8, .24, 1.45), 0x111111, 0, .16, .55),
    P_(new THREE.BoxGeometry(.12, .05, 1.3), 0x2a2a2a, -.42, .03, -.72), P_(new THREE.BoxGeometry(.12, .05, 1.3), 0x2a2a2a, .42, .03, -.72),
    P_(new THREE.BoxGeometry(.97, .09, .12), 0xe0b03a, 0, .5, -.86),
    P_(new THREE.CylinderGeometry(.03, .03, .74, 6), 0x333333, 0, .96, -.2, 0, 0, Math.PI / 2)]), vcMat);
  inner.add(boxes);   // stand-in until models/scooter.js has arrived
  const person = makePerson({ model: 'keeper', pose: 'sit', w: 1.22, face: true, coat: 0xc8641e, coat2: 0x2b3a55, hat: 0x2b3a55, pants: 0x23262e, mitt: 0x151515, scale: 1.08 });
  person.root.position.set(0, .66, .42); inner.add(person.root);
  const lamp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color().setRGB(2.4, 2.1, 1.5), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: .9 }));
  lamp.position.set(0, .66, -1.1); lamp.scale.setScalar(1.3); inner.add(lamp);
  setShadow(root); root.visible = false;
  // the sculpted keeper on the snowmobile (models/scooter.js, tools/blender/scooter.py): one mesh with the rider
  loadScript('models/scooter.js').then(async () => {
    const d = window.SCOOTER, buf = Uint8Array.from(atob(d.glb), c => c.charCodeAt(0));
    const gltf = await new GLTFLoader().parseAsync(buf.buffer, '');
    gltf.scene.updateMatrixWorld(true);
    let src = null; gltf.scene.traverse(o => { if (o.isMesh) src = o; });
    const g = src.geometry.clone().applyMatrix4(src.matrixWorld);
    g.translate(0, d.floor, 0); g.rotateY(Math.PI); g.scale(d.scale, d.scale, d.scale);   // skis on the snow, facing downhill (-z)
    const m0 = src.material, aniso = renderer.capabilities.getMaxAnisotropy();
    for (const t of [m0.map, m0.normalMap, m0.roughnessMap]) if (t) t.anisotropy = aniso;
    const mat = new THREE.MeshStandardMaterial({ map: m0.map, normalMap: m0.normalMap || null, roughnessMap: m0.roughnessMap || null, roughness: 1, metalness: 0, side: THREE.DoubleSide, color: new THREE.Color().setRGB(1.12, 1.1, 1.1) });
    mat.onBeforeCompile = vcLegacy;
    if (GFX) GFX.patchProp(mat, { s1: '2.4', s2: '9.0', fuzz: '.25', weave: '.3', snow: 'uSnowK*.25', ds: true });
    const mesh = new THREE.Mesh(g, mat); mesh.castShadow = mesh.receiveShadow = true;
    boxes.visible = person.root.visible = false; inner.add(mesh);
    lamp.position.set(0, .74, -.78); lamp.scale.setScalar(.75);   // on the headlight
  }).catch(e => console.warn('[chaser] scooter model', e));
  return { root, inner, person, gap: 60, hist: [], lat: 0 };
})();
function chaserAt(z) {   // the keeper drives exactly where you drove
  const H = chaser.hist;
  for (let i = H.length - 1; i > 0; i--) if (H[i - 1].z >= z) { const a = H[i - 1], b = H[i], t = clamp((a.z - z) / Math.max(1e-4, a.z - b.z), 0, 1); return { lat: lerp(a.lat, b.lat, t), h: lerp(a.h, b.h, t) }; }
  return { lat: P.lat, h: 0 };
}
function updateChaser(dt) {
  const C = chaser;
  if (state === 'title' || FREE) { C.root.visible = false; C.gap = 60; C.hist.length = 0; return; }
  if (state === 'play') { G.danger = Math.max(0, G.danger - dt); G.chaseIntro = Math.max(0, G.chaseIntro - dt); }
  C.hist.push({ z: P.z, lat: P.lat, h: P.rocketT > 0 ? 0 : P.h }); if (C.hist.length > 240) C.hist.shift();
  const near = state === 'play' && (G.danger > 0 || G.chaseIntro > 0), tg = state === 'over' && G.caught ? 2.1 : near ? 3.9 : 60;
  C.gap = damp(C.gap, tg, tg < C.gap ? 2.4 : .7, dt);
  C.root.visible = C.gap < 32;
  if (!C.root.visible) return;
  const z = P.z + C.gap, st = chaserAt(z), lv = (st.lat - C.lat) / Math.max(dt, 1e-4); C.lat = st.lat;
  placeOnPath(C.root, st.lat, z, st.h, clamp(-lv * .03, -.3, .3)); spLoopOverride(C.root, st.lat, z, st.h);
  C.inner.position.y = Math.sin(G.T * 21) * .02; C.steer = damp(C.steer || 0, clamp(-lv * .03, -.18, .18), 6, dt);
  C.inner.rotation.z = C.steer + leanOnWall(C, st.lat, z, st.h > .05, dt);
  C.person.arms[0].rotation.x = state === 'over' ? -2.6 + Math.sin(G.T * 9) * .3 : 1.05;   // waves you down when you are caught
  C.person.arms[1].rotation.x = 1.05;
  if (Math.random() < dt * 14) { wpos(st.lat + rand(-.2, .2), z + 1.2, st.h + .25, _a); fx.emit(_a.x, _a.y, _a.z, rand(-.4, .4), rand(.3, 1), rand(1, 3), rand(.4, .7), rand(.2, .35), .5); }
}

function crashPlayer(o, cause) {
  if (state !== 'play') return;
  if (P.rocketT > 0 || P.shieldT > 0) return;          // flying, or just landed from the rocket: nothing can hurt you
  if ((G.runT || 0) < (RACE ? 4 : 10)) return;           // warm-up
  const what = cause || (o && o.kind) || 'ukjent';
  if (G.turboT <= 0 && P.inv <= 0) {
    const vis = o && o.seenT !== undefined ? +((G.runT || 0) - o.seenT).toFixed(2) : null;
    G.lastHit = { what, lane: CTRL.lanes ? P.lane : +P.lat.toFixed(1), t: +(G.runT || 0).toFixed(1), dist: G.dist | 0, visible: vis };
    (G.hits = G.hits || []).push(G.lastHit);
  }
  if (G.turboT > 0) { const p = wpos(P.lat, P.z - 1, 1); addScore(50, p, 'KNAS!', 'gold'); fx.burst(p, 26, 5, .7, .6, 3); G.shake = Math.max(G.shake, .3); buzz(15); return; }
  if (P.inv > 0) return;
  P.inv = PHYS.invT; P.speed *= PHYS.crashSlow; G.chain = 0; G.shake = .35;
  const caught = !FREE && G.danger > 0;
  if (!CTRL.lanes) P.tLat = clamp(P.lat + (P.lat >= (o ? o.u : 0) ? 2.6 : -2.6) * zoneK(P.z), -latMax(P.z), latMax(P.z));
  P.wipe = .6;
  sfx('crash'); buzz(90);
  const p = wpos(P.lat, P.z, 1.2);
  fx.burst(p, 16, 3.5, .6, .5, 2); if (GFX) GFX.impact(p, .9);
  if (caught) { G.caught = true; pop('TATT!', wpos(P.lat, P.z - 3, 2.2), ''); gameOver(); return; }
  RC.boost = 0; if (FREE) { P.sv = 0; P.boostT = 0; G.turbo *= .6; }
  if (FREE) { pop('OI!', wpos(P.lat, P.z - 3, 2.2), 'small'); return; }   // a tumble only costs speed
  G.danger = stumbleWin(); G.stumbles = (G.stumbles || 0) + 1;
  pop('SNUBLET!', wpos(P.lat, P.z - 3, 2.2), 'small');
  setTimeout(() => { if (state === 'play' && G.danger > 0) say(o => wpos(chaser.lat, P.z + chaser.gap, 2.4, o), line('guard'), 1.8, chaser); }, 500);
}

/* ================================================================
   Flerspiller i sanntid: 2–4 sleder i samme kappløp (server/mp.js, via samme worker som rangeringen).
   - Rom: hurtigløp (de som venter på samme bane) eller vennerom med kode og delbar lenke (?rom=KODE).
   - Serveren er et relé. Hver nettleser kjører sin egen slede og sender posisjon 10 ganger i sekundet. De andre
     vises der de antakelig er nå: siste posisjon pluss fart × alder, glattet mot neste måling.
   - Klokken er serverens: alle starter på MP.goAt, og plassering i mål regnes i veggklokke-tid fra den starten.
     Egen rekord og rangering bruker fortsatt spilltiden (RC.fin), som før.
   - Dytt: hver slede skyver seg selv unna de andre, så det blir likt på alle skjermer.
   - Snøball: kasteren sender banen til ballen. Den som blir truffet avgjør det selv og sier fra (k:'h').
   - Medaljer og banekart påvirkes ikke av flerspiller. De datastyrte sledene står over mens du er i et rom.
================================================================ */
const MP_DT = .1, MP_LANES = [-2.4, -.8, .8, 2.4], MP_SAY = ['Au!', 'Hei!', 'Ikke gjør det!', 'Brr!'];
const MP_ERR = { 'finnes-ikke': 'Fant ikke rommet. Sjekk koden.', fullt: 'Rommet er fullt (fire sleder).', 'i-gang': 'Løpet har startet. Prøv igjen når det er ferdig.',
  treg: 'Banen lastet for sakte, så løpet startet uten deg.', tid: 'Rommet ble stengt etter lang pause.', flom: 'Koblingen ble stengt.' };
// funksjonsdeklarasjoner, ikke const: kartet og løpet kan kalle dem før denne filen er kjørt ferdig
function mpAvail() { return !!LB.url && 'WebSocket' in window; }
function mpNow() { return Date.now() + MP.off; }
function mpT() { return MP.goAt ? (mpNow() - MP.goAt) / 1000 : 0; }
function mpSlot(i) { return Number.isInteger(i) && i >= 0 && i < 4; }
function mpEsc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]); }
function mpQ(x, k) { return Number.isFinite(x) ? Math.round(x * k) : 0; }
function mpCourse(id) { return COURSE_MAP.find(c => c.id === id && c.cfg); }
function mpName() { return String(store.get('sj_name', '') || '').slice(0, 16); }
var mpFromMap = false, mpTick = 0;

/* ---- panelet ---- */
function mpView(v) { show('mpStart', v === 'start'); show('mpLobby', v === 'lobby'); }
function mpStatus(t) { $('mpStatus').textContent = t || ''; }
function mpOpen(courseId, joinCode) {
  if (!mpAvail()) return;
  const c = mpCourse(courseId);
  MP.pick = c ? c.id : '';
  mpFromMap = mapOpen(); if (mpFromMap) closeMap(false);
  show('title', false); show('menu', false);
  $('mpLede').textContent = joinCode ? `Du er invitert til rom ${joinCode}. Skriv navnet ditt og bli med.`
    : c ? `${c.name} · ${c.place}. Opptil fire sleder i samme løp. Dytt og snøballer teller, medaljer gjør det ikke.` : 'Skriv inn koden du har fått.';
  $('mpName').value = mpName(); $('mpCode').value = joinCode || '';
  $('mpModes').hidden = !c;
  mpView(MP.ws ? 'lobby' : 'start'); mpStatus('');
  show('mp', true);
  clearInterval(mpTick); mpTick = setInterval(() => { if (!$('mp').classList.contains('hidden') && MP.ws) mpRenderLobby(); }, 250);
  setTimeout(() => (joinCode ? $('mpJoinBtn') : $('mpName')).focus({ preventScroll: true }), 60);
}
function mpClose() {
  mpLeave(); show('mp', false); clearInterval(mpTick);
  if (state !== 'title') { const ret = MAP.ret; show('raceEnd', false); show('pause', false); toTitle(); if (ret) openMap(); return; }   // lobbyen for ny runde: ut av banen
  if (mpFromMap) openMap(); else show('title', true);
}
function mpSaveName() {
  const n = [...$('mpName').value.replace(/[<>&"'`\\\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim()].slice(0, 16).join('');
  if (n) store.set('sj_name', n);
  return n;
}
async function mpAsk(path) {           // /mp/new eller /mp/quick -> kode
  mpSaveName(); auInit(); mpStatus('Kobler til …');
  for (const b of ['mpQuick', 'mpNew']) $(b).disabled = true;
  try {
    const j = await lbFetch(path);
    if (!j || typeof j.code !== 'string' || !/^[A-HJ-NP-Z2-9]{5}$/.test(j.code)) throw new Error('kode');
    mpConnect(j.code);
  } catch (e) { mpStatus(String(e && e.message) === 'for mange' ? 'For mange forsøk. Vent et minutt.' : 'Fikk ikke kontakt med serveren. Prøv igjen.'); }
  finally { for (const b of ['mpQuick', 'mpNew']) $(b).disabled = false; }
}
$('mpQuick').onclick = () => MP.pick && mpAsk('/mp/quick?course=' + encodeURIComponent(MP.pick));
$('mpNew').onclick = () => MP.pick && mpAsk('/mp/new?course=' + encodeURIComponent(MP.pick));
$('mpJoin').addEventListener('submit', e => {
  e.preventDefault();
  const code = $('mpCode').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-HJ-NP-Z2-9]{5}$/.test(code)) { mpStatus('Koden har fem tegn, bokstaver og tall.'); return; }
  mpSaveName(); auInit(); mpConnect(code);
});
$('mpGo').onclick = () => mpSend({ k: 'start' });
$('mpLeave').onclick = () => { if (state !== 'title') { mpClose(); return; } mpLeave(); mpView('start'); mpStatus('Du forlot rommet.'); };   // etter et løp: ut av banen også
$('mpClose').onclick = mpClose;
$('mpShare').onclick = mpShare;
$('mp').addEventListener('keydown', e => { if (e.key === 'Escape') { mpClose(); e.preventDefault(); } e.stopPropagation(); });
$('mp').addEventListener('keyup', e => e.stopPropagation());
async function mpShare() {
  const u = new URL(location.href); u.hash = ''; u.searchParams.set('rom', MP.code);
  const link = u.toString(), text = 'Bli med på akeløp i Jingle Sleigh! Rom ' + MP.code;
  try { if (navigator.share && isTouch) { await navigator.share({ title: 'Jingle Sleigh', text, url: link }); return; } }
  catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(link); MP.note = 'Lenken er kopiert. Send den til vennene dine.'; }
  catch (e) { MP.note = 'Koden er ' + MP.code + '. Lenke: ' + link; }
  MP.noteT = performance.now() + 4000; mpRenderLobby();
}
function mpRenderLobby() {
  if (!MP.ws || !MP.code || !MP.phase) return;
  mpView('lobby');
  const c = mpCourse(MP.course), n = MP.players.length, host = MP.you === MP.host;
  $('mpCourse').textContent = (MP.quick ? 'Hurtigløp · ' : 'Vennerom · ') + (c ? c.name : MP.course);
  $('mpCodeShow').textContent = MP.code;
  const ol = $('mpPlayers'); ol.textContent = '';
  for (const pl of MP.players) {
    const li = document.createElement('li'), b = document.createElement('b'), s = document.createElement('small');
    b.textContent = String(pl.n || 'Anonym').slice(0, 16);
    s.textContent = [pl.i === MP.you ? 'deg' : '', pl.i === MP.host && !MP.quick ? 'vert' : '', heroName(pl.h), MP.phase === 'load' && pl.r ? 'klar' : ''].filter(Boolean).join(' · ');
    if (pl.i === MP.you) li.className = 'me';
    li.append(b, s); ol.append(li);
  }
  for (let k = n; k < 4; k++) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'Ledig plass'; ol.append(li); }
  $('mpGo').hidden = MP.quick || !host; $('mpGo').disabled = n < 2 || MP.phase !== 'lobby';
  let msg = '';
  if (MP.note && performance.now() < MP.noteT) msg = MP.note;
  else if (MP.phase === 'load') msg = 'Laster banen …';
  else if (MP.quick) msg = n < 2 ? 'Leter etter motstandere på denne banen …' : MP.deadline ? `Starter om ${Math.max(0, Math.ceil((MP.deadline - mpNow()) / 1000))} s` : '';
  else msg = host ? (n < 2 ? 'Del koden eller lenken. Start når vennene er med.' : 'Alle med? Trykk Start løpet.') : 'Venter på at verten starter.';
  mpStatus(msg);
}

/* ---- tilkobling ---- */
function mpSend(o) { const ws = MP.ws; if (ws && ws.readyState === 1 && ws.bufferedAmount < 16000) try { ws.send(JSON.stringify(o)); } catch (e) {} }
function mpSync() { for (let k = 0; k < 5; k++) setTimeout(() => mpSend({ k: 'p', c: Date.now() }), k * 220); }   // klokka mot serveren: det raskeste svaret i hele forbindelsen gjelder, så en opptatt side (banen lastes) ikke erstatter en god måling
function mpConnect(code) {
  mpLeave();
  let ws; try { ws = new WebSocket(LB.url.replace(/^http/, 'ws') + '/mp/ws/' + code); } catch (e) { mpStatus('Fikk ikke koblet til.'); return; }
  MP.ws = ws; MP.code = code; MP.err = '';
  ws.onopen = () => { if (MP.ws !== ws) return; mpSend({ k: 'hi', n: mpName() || 'Anonym', h: HERO.id || heroSaved() }); MP.rtt = 1e9; MP.off = 0; mpSync(); };
  ws.onmessage = e => { if (MP.ws === ws && typeof e.data === 'string' && e.data.length < 4000) mpMsg(e.data); };
  ws.onclose = () => { if (MP.ws === ws) { MP.ws = null; mpLostLink(); } };
}
function mpLeave() {
  const ws = MP.ws; MP.ws = null; if (ws) try { ws.close(1000); } catch (e) {}
  if (MP.ai) { RC.rivals = MP.ai; MP.ai = null; }                              // de datastyrte kommer tilbake
  for (const p of MP.peers.values()) mpPeerReset(p);
  mpBallsClear();
  Object.assign(MP, { on: false, code: '', course: '', quick: false, phase: '', you: -1, host: -1, players: [], goAt: 0, fin: 0, res: null, lost: false, ready: false, deadline: 0, note: '' });
  $('raceAgain').disabled = false; $('raceAgain').textContent = 'Kjør igjen';
}
function mpLostLink() {
  const panel = !$('mp').classList.contains('hidden');
  if (MP.on && RACE && (state === 'play' || state === 'paused') && !panel) {   // midt i løpet: kjør videre alene
    MP.lost = true; for (const p of MP.peers.values()) mpPeerHide(p);
    if (!MP.goAt) MP.goAt = mpNow() + 3200;
    pop('MISTET FORBINDELSEN · DU KJØRER ALENE', wpos(P.lat, P.z - 6, 2.6), 'small'); mpRenderEnd();
    return;
  }
  const why = MP.err, pick = MP.pick;
  if (state !== 'title') mpClose(); else mpLeave();                             // lobbyen for ny runde: ut av banen først
  if ($('mp').classList.contains('hidden') && state === 'title') mpOpen(pick || '', '');
  mpView('start');
  mpStatus(why ? MP_ERR[why] || 'Koblingen ble stengt.' : 'Mistet forbindelsen til rommet.');
}
function mpMsg(raw) {
  let o; try { o = JSON.parse(raw); } catch (e) { return; }
  if (!o || typeof o !== 'object') return;
  switch (o.k) {
    case 'P': { const rtt = Date.now() - o.c; if (Number.isFinite(rtt) && rtt >= 0 && rtt < MP.rtt && Number.isFinite(o.s)) { MP.rtt = rtt; MP.off = o.s + rtt / 2 - Date.now(); } return; }
    case 'room': mpRoom(o); return;
    case 'go': if (Number.isFinite(o.at)) MP.goAt = o.at; return;
    case 's': mpSnap(o.i, o.d); return;
    case 'b': mpBallIn(o.i, o.d); return;
    case 'h': mpHitMsg(o.i, o.by); return;
    case 'fin': { const p = mpSlot(o.i) && MP.peers.get(o.i); if (p && Number.isFinite(o.t)) p.fin = Math.max(.1, o.t / 1000); mpRenderEnd(); return; }
    case 'left': if (mpSlot(o.i)) { const p = MP.peers.get(o.i); if (p) mpPeerReset(p); } mpRenderEnd(); return;
    case 'done': MP.phase = 'done'; MP.res = Array.isArray(o.res) ? o.res : null; mpRenderEnd(); return;
    case 'err': MP.err = String(o.m || ''); mpStatus(MP_ERR[MP.err] || 'Noe gikk galt.'); return;
  }
}
function mpRoom(o) {
  const prev = MP.phase;
  Object.assign(MP, { code: String(o.code || '').slice(0, 5), course: String(o.course || '').slice(0, 24), quick: !!o.quick, phase: String(o.phase || ''),
    you: o.you | 0, host: o.host | 0, deadline: Number.isFinite(o.deadline) ? o.deadline : 0,
    players: (Array.isArray(o.players) ? o.players : []).filter(pl => pl && mpSlot(pl.i)).slice(0, 4) });
  for (const pl of MP.players) if (pl.i !== MP.you) { const p = mpPeer(pl.i); if (p) mpDress(p, pl); }
  for (const [i, p] of MP.peers) if (i === MP.you || !MP.players.some(pl => pl.i === i)) mpPeerReset(p);
  if (MP.phase === 'race' && Number.isFinite(o.at) && o.at) MP.goAt = o.at;
  const c = mpCourse(MP.course);
  if (c && MP.preloaded !== c.id) {     // last modellpakkene og banen mens dere venter, så starten ikke må vente på nettet
    MP.preloaded = c.id;
    try { loadAllPacks(); if (c.prep) Promise.resolve(c.prep()).catch(() => {}); } catch (e) {}
  }
  if (MP.phase === 'load' && prev !== 'load') mpLoad();
  else if (MP.phase === 'lobby' && MP.on && prev && prev !== 'lobby') mpBackToLobby();
  mpRenderLobby(); if (MP.on) mpRenderEnd();
}
async function mpLoad() {               // verten startet (eller hurtigløpet er fullt): last banen, still deg på streken, si «klar»
  const c = mpCourse(MP.course);
  if (!c) { mpLeave(); mpView('start'); mpStatus('Denne banen finnes ikke i din versjon av spillet.'); return; }
  MP.goAt = 0; MP.fin = 0; MP.res = null; MP.ready = false; MP.immune = 0; mpBallsClear();
  for (const p of MP.peers.values()) { p.fin = 0; p.s = null; mpPeerHide(p); }
  mpSync(); mpRenderLobby();
  try { if (c.prep) await c.prep(); } catch (e) {}
  if (!MP.ws || MP.phase !== 'load') return;
  MP.on = true; clearInterval(mpTick);
  show('mp', false); show('raceEnd', false); show('menu', false); show('pause', false); if (mapOpen()) closeMap(false);
  if (state === 'paused') { state = 'play'; last = performance.now(); }
  MAP.ret = true;
  c.start();                            // -> startGame -> raceReset -> mpOnReset (når modellene er lastet)
}
function mpOnReset() {
  if (!RACE) return;
  if (RC.rivals && RC.rivals.length) { MP.ai = RC.rivals; RC.rivals = []; }
  for (const r of MP.ai || []) { r.root.visible = r.blob.visible = false; r.trail.reset(); }
  RC.ghost = null; if (RC.ghostObj) RC.ghostObj.visible = false;
  RC.count = 99; G.slowT = 0;
  P.lat = P.tLat = MP_LANES[(MP.you >= 0 ? MP.you : 0) % 4];   // hver sin startplass på streken
  $('raceDelta').textContent = MP.quick ? 'Hurtigløp' : 'Rom ' + MP.code; $('raceDelta').className = '';
  $('pauseLede').textContent = 'Løpet går videre for de andre mens du har pause.';
  if (MP.phase === 'load' && !MP.ready) { MP.ready = true; mpSend({ k: 'ready' }); }
}
function mpBackToLobby() {              // noen trykket «Ny runde»: alle tilbake til lobbyen, banen står i bakgrunnen
  MP.goAt = 0; MP.ready = false; MP.fin = 0;
  show('raceEnd', false); mpView('lobby'); show('mp', true);
  clearInterval(mpTick); mpTick = setInterval(() => { if (!$('mp').classList.contains('hidden') && MP.ws) mpRenderLobby(); }, 250);
}
function mpWaitShow(el) {
  const left = MP.players.filter(pl => pl.i !== MP.you && !pl.r).length;
  const txt = left ? `Venter på ${left === 1 ? 'én spiller' : left + ' spillere'} …` : 'Gjør deg klar …';
  if (RC.shown !== txt) { RC.shown = txt; el.textContent = txt; const s = document.createElement('small'); s.textContent = 'Kappløp mot ' + (MP.players.length - 1) + ' · dytt og snøball er lov'; el.append(s); el.style.display = 'block'; }
}

/* ---- løpet: send egen posisjon, vis de andre ---- */
function mpRace(dt) {
  if (RC.t === 0 && !RC.done) RC.count = MP.goAt ? Math.max(0, (MP.goAt - mpNow()) / 1000) : 99;
  G.slowT = 0; MP.immune = Math.max(0, MP.immune - dt);
  const now = performance.now();
  if (MP.ws && now >= MP.sendAt) {
    MP.sendAt = now + MP_DT * 1000;
    const f = (P.air ? 1 : 0) | (P.duck > .5 ? 2 : 0) | (P.wipe > 0 ? 4 : 0) | (P.boostT > 0 ? 8 : 0) | (RC.done ? 16 : 0);
    mpSend({ k: 's', d: [mpQ(Math.max(0, mpT()), 100), mpQ(P.lat, 100), mpQ(P.z, 100), mpQ(P.h, 100), mpQ(P.speed, 10), mpQ(P.latV || 0, 10), mpQ(P.vh || 0, 10), f] });
  }
  const t = mpT();
  for (const p of MP.peers.values()) mpPeerStep(p, t, dt);
  mpBallsStep(dt);
}
function mpPeer(i) {
  if (!mpSlot(i) || i === MP.you) return null;
  let p = MP.peers.get(i); if (p) return p;
  const root = new THREE.Group(), inner = new THREE.Group(); root.add(inner); scene.add(root);
  inner.add(makeSled({ len: 1.7, wid: .72, runner: 0x2a2d33, wood: 0x7d5532, slats: 6 }));
  const person = makePerson({ model: 'thief1', pose: 'sit', w: 1.15, face: true, coat: 0x2f4f7a, hat: 0x7a2a26, pants: 0x34302c, scale: 1 });
  person.root.position.set(0, .36, .08); inner.add(person.root);
  const blob = new THREE.Mesh(blobGeo, blobMat); blob.scale.set(1.5, 1, 2.4); scene.add(blob);
  setShadow(root);
  const tag = mpTag(); tag.position.set(0, 2.4, 0); root.add(tag);
  p = { i, root, inner, person, blob, tag, trail: new Trail([-.36, .36], .06, 90), s: null, seen: 0, u: 0, z: 0, h: 0, v: 0, uv: 0, shown: false, fin: 0, wob: 0, name: '', wears: '' };
  root.visible = blob.visible = false;
  MP.peers.set(i, p); return p;
}
function mpTag() {                      // navnet over hodet: lerret som tekstur
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  sp.scale.set(2.6, .65, 1); sp.renderOrder = 6; sp.userData.cv = cv; return sp;
}
function mpTagText(sp, text) {
  const cv = sp.userData.cv, g = cv.getContext('2d'); let size = 34;
  g.clearRect(0, 0, cv.width, cv.height); g.textAlign = 'center'; g.textBaseline = 'middle';
  do { g.font = `700 ${size}px Inter, system-ui, sans-serif`; size -= 2; } while (g.measureText(text).width > 236 && size > 14);
  g.lineJoin = 'round'; g.lineWidth = 7; g.strokeStyle = 'rgba(8,14,34,.85)'; g.strokeText(text, 128, 34);
  g.fillStyle = '#fff'; g.fillText(text, 128, 34); sp.material.map.needsUpdate = true;
}
function mpDress(p, pl) {
  const name = String(pl.n || 'Spiller').slice(0, 16);
  if (name !== p.name) { p.name = name; mpTagText(p.tag, name); }
  const hero = String(pl.h || '');
  if (hero !== p.wears && heroList().some(h => h.id === hero)) {
    p.wears = hero;
    heroParts(hero, true).then(parts => { if (p.wears === hero) wearHero(p.inner, parts); }).catch(() => { p.wears = ''; });
  }
}
function mpSnap(i, d) {
  if (!mpSlot(i) || i === MP.you || !Array.isArray(d) || d.length !== 8 || !d.every(Number.isFinite)) return;
  const p = MP.peers.get(i); if (!p) return;
  p.s = { t: d[0] / 100, u: clamp(d[1] / 100, -40, 40), z: clamp(d[2] / 100, -1e5, 50), h: clamp(d[3] / 100, -2, 80), v: clamp(d[4] / 10, -5, 90),
    uv: clamp(d[5] / 10, -30, 30), vh: clamp(d[6] / 10, -60, 60), f: d[7] | 0 };
  p.seen = performance.now();
}
function mpPeerStep(p, t, dt) {
  const s = p.s;
  if (!s || MP.lost || performance.now() - p.seen > 5000) { if (p.shown) mpPeerHide(p); return; }
  const age = MP.goAt && t > 0 ? clamp(t - s.t, 0, .6) : 0, air = s.f & 1;
  const ez = s.z - s.v * age, lm = latMax(ez), eu = clamp(s.u + s.uv * age, -lm, lm), eh = air ? Math.max(0, s.h + s.vh * age - .5 * PHYS.gravity * age * age) : s.h;
  if (!p.shown || Math.abs(ez - p.z) > 12) { p.z = ez; p.u = eu; p.h = eh; p.shown = true; p.trail.reset(); }
  else { const k = 1 - Math.exp(-10 * dt); p.z -= s.v * dt; p.u = clamp(p.u + s.uv * dt, -lm, lm); p.z += (ez - p.z) * k; p.u += (eu - p.u) * k; p.h += (eh - p.h) * k; }   // kjører videre med siste fart mellom meldingene, og trekkes mot der den skal være
  p.v = s.v; p.uv = s.uv;
  const near = Math.abs(p.z - P.z) < 260; p.root.visible = p.blob.visible = near;
  if (!near) return;
  p.wob = Math.max(0, p.wob - dt * 1.6); if (s.f & 4) p.wob = Math.max(p.wob, .5);
  placeOnPath(p.root, p.u, p.z, p.h + .035, clamp(-Math.atan2(s.uv, Math.max(10, s.v)), -.5, .5), air ? clamp(s.vh * .018, -.18, .14) : 0);
  p.inner.rotation.z = clamp(-s.uv * .05, -.35, .35) + Math.sin(p.wob * 20) * p.wob * .35 + leanOnWall(p, p.u, p.z, p.h > .05, dt);   // tipped with the ground across the slope
  p.trail.push(p.u, p.z, p.h < .05, 0);
  wpos(p.u, p.z, .04, p.blob.position); p.blob.rotation.y = pathYaw(p.z);
  // dytt: du skyver deg selv unna. Den andre gjør det samme på sin skjerm.
  if (!fin && RC.t > 0 && Math.abs(p.z - P.z) < 1.6 && Math.abs(p.u - P.lat) < 1.15 && !P.air && p.h < .5) {
    const side = Math.sign(P.lat - p.u) || (MP.you < p.i ? -1 : 1);
    P.tLat = clamp(P.tLat + side * 10 * dt, -latMax(P.z), latMax(P.z));
  }
}
function mpPeerHide(p) { p.root.visible = p.blob.visible = false; p.shown = false; p.trail.reset(); }
function mpPeerReset(p) { mpPeerHide(p); p.s = null; p.fin = 0; }
function mpRows() {                     // til raceStandings (HUD og resultat). Navnet er escapet: de listene bruker innerHTML.
  const out = [];
  for (const pl of MP.players) {
    if (pl.i === MP.you) continue;
    const p = MP.peers.get(pl.i); if (!p) continue;
    out.push({ name: mpEsc(p.name || 'Spiller'), raw: p.name || 'Spiller', z: p.shown ? p.z : 0, fin: p.fin || 0, v: p.v || 0, peer: p.i });
  }
  return out;
}
function mpFinish() {                   // i mål: tid fra felles start, samme regning som RC.fin
  if (!MP.goAt) return;
  MP.fin = Math.max(.1, mpT() - (-P.z - RACE_LEN) / Math.max(1, P.speed));
  if (!MP.lost) mpSend({ k: 'fin', t: Math.round(MP.fin * 1000) });
}
function mpRenderEnd() {
  if (!MP.on || !RC.done) return;
  const st = raceStandings(), ol = $('raceRes'), all = MP.phase === 'done' || MP.lost;
  ol.textContent = '';
  st.forEach((a, k) => {
    const li = document.createElement('li'), n = document.createElement('span'), t = document.createElement('span');
    if (a.me) li.className = 'me';
    n.textContent = (k + 1) + '. ' + (a.me ? 'Du' : a.raw || 'Spiller');
    t.textContent = a.fin ? fmtTime(a.fin) : all ? 'ikke i mål' : 'kjører …';
    li.append(n, t); ol.append(li);
  });
  const place = st.findIndex(a => a.me) + 1, c = mpCourse(MP.course);
  $('raceTitle').textContent = place === 1 ? 'Du vant!' : place + '. plass';
  $('raceDay').textContent = (MP.lost ? 'Uten forbindelse' : MP.quick ? 'Hurtigløp' : 'Rom ' + MP.code) + (c ? ' · ' + c.name : '');
  const again = $('raceAgain');
  again.textContent = MP.lost ? 'Kjør igjen alene' : all ? 'Ny runde' : 'Venter på de andre …'; again.disabled = !all;
  $('raceQuit').textContent = 'Forlat rommet';
}

/* ---- snøballer mellom spillerne ---- */
function mpTargets(consider) {
  for (const p of MP.peers.values()) if (p.shown && !p.fin && p.s && !(p.s.f & 16)) consider(p.z, p.u, p.v, p.uv, .8 + p.h, 1.5);
}
function mpThrow(b) {
  if (!MP.goAt || MP.lost) return;
  mpSend({ k: 'b', d: [mpQ(Math.max(0, mpT()), 100), mpQ(b.z, 100), mpQ(b.lat, 100), mpQ(b.h, 100), mpQ(b.vz, 100), mpQ(b.vl, 100), mpQ(b.vh, 100)] });
}
function mpBallMeetsPeer(s) {           // din ball møter en annen slede: et dunk her, poengene kommer når den andre sier fra
  for (const p of MP.peers.values()) if (p.shown && !p.fin && Math.abs(s.z - p.z) < 1.5 && Math.abs(s.lat - p.u) < 1.05 && Math.abs(s.h - (p.h + .8)) < 1.4) {
    fx.burst(wpos(s.lat, s.z, s.h), 14, 3, .5, .4, 1.2); return true;
  }
  return false;
}
function mpBallIn(i, d) {
  if (!MP.on || MP.lost || !mpSlot(i) || i === MP.you || !Array.isArray(d) || d.length !== 7 || !d.every(Number.isFinite)) return;
  const it = sbPool.find(q => !q.used); if (!it) return;
  const b = { it, by: i, z: clamp(d[1] / 100, -1e5, 50), lat: clamp(d[2] / 100, -40, 40), h: clamp(d[3] / 100, -2, 40), vz: clamp(d[4] / 100, -20, 120), vl: clamp(d[5] / 100, -20, 20), vh: clamp(d[6] / 100, -20, 30), life: 2.4 };
  it.used = true; it.m.visible = true;
  mpBallMove(b, clamp(mpT() - d[0] / 100, 0, .4));          // den har allerede vært i lufta en stund
  MP.balls.push(b);
}
function mpBallMove(b, dt) { b.z -= b.vz * dt; b.lat += b.vl * dt; b.vh -= 12 * dt; b.h += b.vh * dt; b.life -= dt; }
function mpBallsStep(dt) {
  for (let k = MP.balls.length - 1; k >= 0; k--) {
    const b = MP.balls[k]; mpBallMove(b, dt);
    const kill = () => { b.it.used = false; b.it.m.visible = false; MP.balls.splice(k, 1); };
    if (!RC.done && P.inv <= 0 && MP.immune <= 0 && Math.abs(b.z - P.z) < 1.1 && Math.abs(b.lat - P.lat) < .85 && Math.abs(b.h - (P.h + .85)) < 1.1) { mpGotHit(b.by); kill(); continue; }
    let other = false;
    for (const p of MP.peers.values()) if (p.i !== b.by && p.shown && Math.abs(b.z - p.z) < 1.5 && Math.abs(b.lat - p.u) < 1.05 && Math.abs(b.h - (p.h + .8)) < 1.4) { other = true; break; }
    if (other) { fx.burst(wpos(b.lat, b.z, b.h), 14, 3, .5, .4, 1.2); kill(); continue; }
    if (b.h <= 0 || b.life <= 0) { if (b.h <= 0) fx.burst(wpos(b.lat, b.z, .1), 8, 1.6, .4, .35, 1); kill(); continue; }
    wpos(b.lat, b.z, b.h, b.it.m.position);
  }
}
function mpBallsClear() { for (const b of MP.balls) { b.it.used = false; b.it.m.visible = false; } MP.balls.length = 0; }
function mpGotHit(by) {                 // samme straff som en tyveball, litt mildere
  const p = MP.peers.get(by), who = (p && p.name ? p.name : 'noen').toUpperCase();
  G.hitsTaken++; P.speed *= .8; P.wipe = .6; RC.boost = 0; G.chain = 0; G.shake = Math.max(G.shake, .35); sfx('crash'); buzz([30, 30, 50]);
  pop('TRUFFET AV ' + who + '!', wpos(P.lat, P.z - 4, 2.4), 'small'); fx.burst(wpos(P.lat, P.z - .3, 1.2), 40, 5, .8, .6, 2);
  MP.immune = 1.2; mpSend({ k: 'h', by });
}
function mpHitMsg(i, by) {
  if (!MP.on || !mpSlot(i) || !mpSlot(by) || i === MP.you) return;
  const p = MP.peers.get(i); if (!p || !p.shown) return;
  p.wob = 1.2; fx.burst(wpos(p.u, p.z, 1.2), 24, 4, .7, .5, 1.5);
  if (by !== MP.you) return;
  G.hitsGiven++; raceBoost(2.5); addTurbo(.08);
  addScore(200, wpos(p.u, p.z, 2.6), 'FULLTREFFER!', 'gold'); say(o => wpos(p.u, p.z, 2.6, o), MP_SAY[(Math.random() * MP_SAY.length) | 0], 1.4, p, true);
  sfx('smash'); buzz(14);
}

/* ---- sluttskjermen: «Ny runde» går via rommet, «Forlat rommet» via toTitle ---- */
{
  const again0 = $('raceAgain').onclick;
  $('raceAgain').onclick = e => {
    if (!MP.on) return again0(e);
    if (MP.lost) { mpLeave(); return again0(e); }
    if (MP.phase === 'done') mpSend({ k: 'again' });
  };
}
/* ---- invitasjonslenke: ?rom=KODE åpner panelet når startskjermen er klar ---- */
{
  const q = new URLSearchParams(location.search).get('rom'), code = String(q || '').toUpperCase();
  if (/^[A-HJ-NP-Z2-9]{5}$/.test(code)) {
    try { const u = new URL(location.href); u.searchParams.delete('rom'); history.replaceState(null, '', u); } catch (e) {}
    let tries = 0;
    const tryOpen = () => { if (state === 'title' && mpAvail()) mpOpen('', code); else if (++tries < 60) setTimeout(tryOpen, 500); };
    setTimeout(tryOpen, 900);
  }
}
window.__mp = { MP, open: mpOpen, leave: mpLeave, send: mpSend, throwBall, t: mpT,
  peers: () => [...MP.peers.values()].filter(p => p.s).map(p => ({ i: p.i, name: p.name, shown: p.shown, vis: p.root.visible, z: p.z, u: p.u, fin: p.fin, wears: p.wears })) };
/* ================================================================
   Update
================================================================ */
let camInit = true;
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
function updatePlayer(dt) {
  updateRigs(dt);
  const steer = CTRL.lanes ? 0 : keys.r - keys.l;
  if (state === 'title' && CTRL.lanes) {           // attract autopilot: pick the lane with the most room ahead
    let bestL = P.lane, bestD = -1;
    for (const l of [P.lane, -1, 0, 1]) {
      let dmin = 60; const u = laneU(l, P.z);
      for (const c of nearbyChunks(P.z - 20)) for (const o of c.colliders) { const dz = P.z - o.z; if (dz > -1 && dz < dmin && Math.abs(o.u - u) < (o.w || o.r) + .5) dmin = dz; }
      for (const g of groomers) { const dz = P.z - g.z - 3; if (dz > -1 && dz < dmin && Math.abs(g.u - u) < 1.5) dmin = dz; }
      for (const m of machines) { const dz = P.z - m.z - 3; if (!m.ramp && dz > -7 && dz < dmin && m.lane === l) dmin = dz; }
      if (dmin > bestD + (l === P.lane ? -4 : 4)) { bestD = dmin; bestL = l; }
    }
    P.lane = bestL;
  } else if (state === 'title') {
    // attract mode autopilot
    let t = Math.sin(G.T * .35) * 4.5;
    const o = obstacleAhead(P.z, t, 0, 22, 1.8); if (o) t = o.u > 0 ? o.u - o.r - 3 : o.u + o.r + 3;
    t *= zoneK(P.z); P.tLat = damp(P.tLat, clamp(t, -latMax(P.z), latMax(P.z)), 2, dt);
  }
  P.tuck = FREE && state === 'play' && !!keys.tuck && !P.air;   // lie flat: faster, but the sled turns more slowly
  if (P.tuck) P.duck = Math.max(P.duck, .08);
  if (FREE && state === 'play') {   // the arrows turn the sled and it holds that line until you turn it back (quicker back than out)
    if (isTouch && !steer) {   // phone: how far you push the stick is how sharply you go
      const want = stick.x * 11, rate = (stick.id === null || want * (P.sv || 0) < 0 ? 45 : 32) * (P.tuck ? .6 : 1);
      P.sv = (P.sv || 0) + clamp(want - (P.sv || 0), -rate * dt, rate * dt);
    } else if (steer) P.sv = clamp((P.sv || 0) + steer * (steer * (P.sv || 0) < 0 ? 33 : 18) * (P.tuck ? .5 : 1) * dt, -13, 13);
    else if (Math.abs(P.sv || 0) < 1.6) P.sv = damp(P.sv || 0, 0, 8, dt);   // let go close to straight and it settles straight
  } else P.sv = damp(P.sv || 0, steer * 11, steer ? 4 : 7, dt);
  const lm = latMax(P.z);
  // centrifugal pull: curves drag the sled outward, you have to steer against them
  P.kap = cx(P.z - 1) - 2 * cx(P.z) + cx(P.z + 1);
  const prev = P.lat;
  if (CTRL.lanes) {
    P.tLat = laneU(P.lane, P.z);
    if (state === 'title') P.lat = damp(P.lat, P.tLat, PHYS.laneK, dt);
    else { P.ltT = (P.ltT ?? 9) + dt; const k = Math.min(1, P.ltT / PHYS.laneChangeT), e = 1 - (1 - k) ** 3;   // constant 0.16 s, ease-out
      P.lat = lerp(P.lf0 ?? P.lane, P.lane, e) * laneW(P.z); }
  } else if (fin && state === 'play') {
    P.sv = 0; P.tLat = damp(P.tLat, 0, 2.2, dt); P.lat = damp(P.lat, P.tLat, 4, dt);
  } else {
    let pull = state === 'play' && !FREE ? -P.kap * P.speed * P.speed * .17 : 0;
    if (state === 'play' && lofMode() && !P.air) {   // the turn throws you out, and the banked wall pushes back the higher you climb
      pull = clamp(-P.kap * P.speed * P.speed * LOF_PULL.out, -LOF_PULL.max, LOF_PULL.max) - clamp((lofBerm(P.lat + .4, P.z) - lofBerm(P.lat - .4, P.z)) / .8 * LOF_PULL.wall, -LOF_PULL.max, LOF_PULL.max);
    }
    P.tLat = clamp(P.tLat + (P.sv + pull) * dt, -lm, lm);
    if (FREE && Math.abs(P.tLat) >= lm && P.sv * P.tLat > 0) P.sv = 0;   // at the edge the sled straightens along the fence
    P.lat = damp(P.lat, P.tLat, P.ice > 0 ? 1.1 : FREE ? 7.5 : 4.5, dt);
  }
  P.latV = (P.lat - prev) / Math.max(dt, 1e-4);
  if (P.duck > 0 && P.duck - dt <= 0) P.duckEndT = G.T;
  P.jumpBuf = Math.max(0, (P.jumpBuf || 0) - dt);
  P.duck = Math.max(0, P.duck - dt); P.dk = damp(P.dk, P.duck > 0 ? 1 : 0, 16, dt);
  let target = state === 'title' ? LV.speed.title + zoneW(P.z) * 5 : PHYS.speedAt(G.dist, zoneW(P.z), LV);
  if (state === 'over') target = 0;
  if (PICK) target = calmMotion() ? 6.5 : 14;
  if (G.turboT > 0) target *= 1.3;
  if (P.rocketT > 0) target *= 1.35;
  if (state === 'play') target += P.spBoost || 0;
  if (FREE && state === 'play') {
    if (onFace(-P.z)) target += HENG.speed;              // the steep face is fast
    if (P.tuck) target += SPEEDY.tuck;                   // lying flat
    if (P.boostT > 0) target += SPEEDY.boost;
    if (RACE && RC.drafting) target += SPEEDY.draft;
    P.carve = damp(P.carve || 0, P.air ? 0 : Math.abs(P.latV || 0), 5, dt);
    target -= clamp(P.carve - SPEEDY.freeTurn, 0, 12) * SPEEDY.turnCost;   // going sideways scrubs off speed: straight lines are fast
  }
  if (RACE) target = raceTarget(target);
  if (tsMode() && !P.air && state === 'play') target -= 3.6 * Math.max(0, tsDepth(-P.z) - .35);   // deep snow holds you back, ploughed road is quick
  P.magT = Math.max(0, (P.magT || 0) - dt); P.shieldT = Math.max(0, (P.shieldT || 0) - dt);
  // brake: drag your boots in the snow (hold a finger on the screen, or Shift/B)
  P.braking = FEATURES.brake && state === 'play' && G.turboT <= 0 && (keys.brake || touch.brake);
  if (P.braking) target = Math.max(11, target * .5);
  if (P.boostT > 0) { P.boostT -= dt; G.turbo = Math.max(0, P.boostFrom * P.boostT / P.boostDur); }
  if (fin && state === 'play') { P.braking = false; P.tuck = false; }
  P.speed = damp(P.speed, target, state === 'over' ? 1.5 : G.turboT > 0 || P.boostT > 0 ? 2 : P.braking ? 2.2 : FREE && RC.drafting ? 1.1 : PHYS.accel, dt);
  if (P.braking && !P.air && P.speed > 12) for (let k = 0; k < 3; k++) { wpos(P.lat + (k - 1) * .25, P.z - .8, .05, _a); fx.emit(_a.x, _a.y, _a.z, rand(-2, 2), rand(1.5, 3.5), rand(-4, -1), rand(.4, .7), rand(.2, .35), .85); }
  if (P.big && P.big.lip) P.speed = P.big.v;            // no speed lost in the air over the creek
  if (fin && state === 'play') finishSlide(dt);
  const zPrev = P.z;
  if (!P.loop) P.z -= P.speed * dt;
  if (state === 'play' && !P.loop) {                    // into a loop?
    const s = spSlotAt(-P.z);
    if (s && s.type === 'loop' && -zPrev < s.dL && -P.z >= s.dL) {
      const ok = P.speed >= s.need || P.rocketT > 0 || G.turboT > 0;
      P.loop = { s, tab: spLoopTab(s), dist: 0, ok, fall: null }; G.loopS = s;
      P.rocketT = 0; P.air = false; P.big = null; P.h = 0; P.onRoof = false; P.climbT = -1; P.duck = 0;
      if (ok) pop('LOOP!', wpos(P.lat, P.z - 4, 2.4), 'gold');
    }
  }
  if (P.loop) {
    const Lp = P.loop, T = Lp.tab, s = Lp.s;
    if (!Lp.fall) {
      Lp.dist += P.speed * dt;
      if (!Lp.ok && Lp.dist >= T.total * .2) {         // too slow: you lose your grip near the top and drop off
        spLoopAt(T, Lp.dist); Lp.fall = { pos: _lq.clone().addScaledVector(_ls, P.lat), vel: _lt.clone().multiplyScalar(P.speed * .3) };
        pop('FOR TREG!', wpos(P.lat, P.z - 4, 3), ''); buzz(30);
      } else if (Lp.dist >= T.total) {                  // round!
        P.loop = null; P.z = -s.dE; P.h = 0; P.landT = G.T; P.squash = .6;
        addScore(500, wpos(P.lat, P.z - 3, 2.5), 'LOOP!', 'gold'); addTurbo(.12); fx.burst(wpos(P.lat, P.z, .2), 24, 4, .6, .5, 1.5);
      } else P.z = -(s.dL + Lp.dist / T.total * SPX.loop.Lz);
    }
    if (P.loop && Lp.fall) {
      const F = Lp.fall; F.vel.y -= PHYS.gravity * dt; F.pos.addScaledVector(F.vel, dt); P.z = F.pos.z;
      const lat = clamp(F.pos.x - cx(P.z), -latMax(P.z), latMax(P.z));
      if (F.pos.y <= gY(lat, P.z)) {
        P.loop = null; P.h = 0; P.lat = lat; P.lane = clamp(Math.round(lat / laneW(P.z)), -1, 1); P.lf0 = lat / laneW(P.z); P.ltT = 0;
        fx.burst(wpos(lat, P.z, .3), 30, 5, .8, .6, 2); crashPlayer({ u: lat }, 'for treg i loopen');
      }
    }
  }
  if (state === 'play') { G.dist += P.speed * dt; G.score += P.speed * dt * .5 * SAVE.lvl * G.zm; }
  // free run: how much the ground under the sled rose or fell this frame
  let fbStep = 0, crest = false;
  if (FREE) {
    const fb = freeBumps(P.lat, P.z) - freeDrop(P.z); fbStep = P.fb === undefined ? 0 : fb - P.fb; P.fb = fb;
    freeBumps(P.lat, P.z); const rise = (P.fj === undefined ? 0 : bumpJump - P.fj) / Math.max(dt, 1e-4); P.fj = bumpJump;   // only the big mounds and a few kickers
    P.fbPeak = P.air ? 0 : Math.max((P.fbPeak || 0) - 14 * dt, rise);
    crest = state === 'play' && !P.air && P.fbPeak > 3.4 && rise < .8;
    const t = (-P.z) % HENG.every;
    if (state === 'play' && hasDrop(-P.z) && !P.air && t > HENG.lip + .5 && t < HENG.lip + 5 && P.lipAt !== Math.floor(-P.z / HENG.every)) { P.lipAt = Math.floor(-P.z / HENG.every); crest = true; P.fbPeak = 4; }
    if (state === 'play' && hasDrop(-P.z) && t > HENG.lip - 34 && t < HENG.lip - 28 && P.hengAt !== Math.floor(-P.z / HENG.every)) { P.hengAt = Math.floor(-P.z / HENG.every); if (!(RACE && Math.abs(-P.z - RACE_LEN) < 60)) pop('HENG!', wpos(P.lat, P.z - 12, 3.2), 'gold'); }
  }
  // ramps
  let onRamp = null, rh = 0;
  for (const c of nearbyChunks(P.z)) for (const r of c.ramps) {
    const t = ((r.z + r.L / 2) - P.z) / r.L;
    if (t >= 0 && t <= 1 && Math.abs(P.lat - r.u) < r.w / 2) { onRamp = r; rh = t * r.H; }
    else if ((r.big || r.soft) && !onRamp) rh = Math.max(rh, rampLift(r, P.lat, P.z));
  }
  if (CTRL.lanes && FEATURES.groomerRoofs && P.rocketT <= 0 && state !== 'title') roofStep(P, P.speed, dt, machines);
  if (P.rocketT > 0) {                                  // rocket sled: up and over everything
    P.rocketT -= dt; P.air = false; P.duck = 0; onRamp = null;
    P.h = damp(P.h, 5.2, 3.5, dt);
    wpos(P.lat + rand(-.15, .15), P.z + .9, P.h + .25, _a);
    for (let k = 0; k < 2; k++) fx.emit(_a.x, _a.y, _a.z, rand(-.6, .6), rand(-1.5, .2), rand(5, 9), rand(.25, .45), rand(.18, .32), 1, 3.2, 1.5, .45);
    if (P.rocketT <= 0) { P.rocketT = 0; P.air = true; P.airT = 0; P.vh = 1; P.manual = true; P.shieldT = 1.1; }
  } else if (P.loop) {
    // riding the loop (position set below)
  } else if (P.air && !P.big) {
    P.airT += dt; P.vh -= (P.airG || PHYS.gravity) * dt; P.h += P.vh * dt - fbStep;
    const gh = Math.max(onRamp ? rh : 0, roofGround(P, machines));
    if (P.h <= gh) {
      P.h = gh; P.air = false; P.landT = G.T; P.onRoof = gh >= PHYS.ROOF_HEIGHT - .01; if (P.soft) { P.soft = false; P.squash = .5; } sfx('land'); buzz(10);
      if (FREE && P.airT > .28) {                       // how you come down matters
        const side = Math.abs(P.latV);
        if (side < 3) { raceBoost(2.5); addTurbo(.14); if (!RACE) P.speed += 1.5; pop('REN LANDING!', wpos(P.lat, P.z - 5, 1.6), 'blue'); }
        else if (side > 9) { P.speed *= .9; pop('SKJEV LANDING', wpos(P.lat, P.z - 5, 1.6), 'small'); }
      }
      if (FREE) landTricks();
      P.airG = 0; if (P.hj) hoppLanded();
      if (P.jumpBuf > 0) { P.jumpBuf = 0; jump(); }
      fx.burst(wpos(P.lat, P.z, .1), 24, 3.5, .6, .55, 1.2);
      if (state === 'play' && !FREE && P.airT > .3 && !P.manual) addScore(Math.round(P.airT * 220), wpos(P.lat, P.z - 3, 2.5), P.airT > .5 ? 'LUFTIG!' : 'HOPP!', 'blue');
      P.squash = 1; P.manual = false;
      if (P.trick) { addScore(300, wpos(P.lat, P.z - 3, 2.5), 'TRIKS!', 'gold'); addTurbo(.1); P.trick = 0; }
    }
  } else if (P.climbT >= 0 || P.onRoof) {
    // on a groomer: roofStep keeps the height
  } else if (!P.big) {
    if (crest && !onRamp && !P.ramp) {                  // over the top of a heap and into the air
      P.air = true; P.airT = 0; P.manual = true; P.vh = clamp(P.fbPeak * .3 + 2, 3, 6); P.h = .03; P.fbPeak = 0;
      fx.burst(wpos(P.lat, P.z, .1), 14, 2.8, .45, .4, 1.1); G.hops = (G.hops || 0) + 1;
    } else if (P.ramp && !onRamp) {
      const t = ((P.ramp.z + P.ramp.L / 2) - P.z) / P.ramp.L;
      P.air = true; P.airT = 0; P.h = P.rampH;
      P.vh = t > 1 ? (FREE ? P.speed * .16 + 7.5 : P.speed * .12 + 3) : 0; if (FREE && t > 1) P.frRamp = true;
      if (t > 1 && P.ramp.big) { P.vh = P.speed * .2 + (P.ramp.final ? 8.6 : 7.6); P.airG = P.ramp.final ? 21.5 : 19; P.hj = { z: P.z, final: P.ramp.final }; G.shake = Math.max(G.shake, .18); fx.burst(wpos(P.lat, P.z, .1), 26, 4, .6, .45, 1.6); }
      if (t > 1) { sfx('jump'); P.manual = false; track('jump'); }
    } else P.h = rh;
  }
  // the ground can fall away under you: the lip of the long jump, the edge of the bridge
  if (state === 'play' && !P.loop && P.rocketT <= 0) {
    const gH = spH(P.lat, P.z, false);
    if (P.big) {
      const B = P.big; P.airT += dt; B.vh -= B.g * dt; B.hp += B.vh * dt; P.h = B.hp - gH; P.air = true;
      if (P.h <= 0) {
        P.h = 0; P.air = false; P.big = null; P.landT = G.T; P.squash = 1; sfx('land'); buzz(12);
        fx.burst(wpos(P.lat, P.z, .1), 24, 3.5, .6, .55, 1.2);
        if (gH < -1) { fx.burst(wpos(P.lat, P.z, .2), 40, 6, .9, .7, 2.5, [1.6, 2.2, 3.2]); pop('PLASK!', wpos(P.lat, P.z - 3, 2.2), 'blue'); crashPlayer({ u: P.lat }, 'plask i bekken'); }
        else if (B.lip) addScore(Math.round(P.airT * 400), wpos(P.lat, P.z - 3, 2.5), 'LANGT HOPP!', 'gold');
        if (P.jumpBuf > 0) { P.jumpBuf = 0; jump(); }
      }
    } else if (P.gH !== undefined && gH < P.gH - .5 && P.climbT < 0 && !P.onRoof) {
      const lip = !P.air && P.gH > SPX.hopp.kickH * .5;
      const hs = spSlotAt(-P.z);
      P.big = { hp: P.gH + (P.air ? P.h : 0), v: P.speed, vh: P.air ? P.vh : lip ? P.speed * (hs && hs.kv || SPX.hopp.kickV) : 0, g: lip ? SPX.hopp.G : PHYS.gravity, lip };
      P.air = true; P.airT = 0; P.manual = true; P.h = P.big.hp - gH;
      if (lip) { sfx('jump'); G.shake = Math.max(G.shake, .15); fx.burst(wpos(P.lat, P.z, .1), 20, 3.5, .5, .4, 1.4); }
    }
    P.gH = gH;
  } else P.gH = undefined;
  P.ramp = onRamp; P.rampH = rh;
  playerTrail.push(P.lat, P.z, !PICK && !P.air && !P.loop && P.h < .05 && state !== 'over', clamp(-P.latV * .035, -.35, .35));
  // position & pose
  placeOnPath(player, P.lat, P.z, P.h, FREE ? clamp(-Math.atan2(P.latV, Math.max(10, P.speed)), -.5, .5) : clamp(-P.latV * .03, -.25, .25), P.air ? clamp((P.big ? P.big.vh : P.vh) * .018, -.18, .14) : (onRamp ? -.15 : FREE ? Math.atan((freeBumps(P.lat, P.z - .7) - freeBumps(P.lat, P.z + .7)) / 1.4) * .8 : 0));
  if (P.loop) { if (P.loop.fall) player.position.copy(P.loop.fall.pos); else spLoopPose(P.loop.tab, P.loop.dist, P.lat, player); }
  else if (FREE && !P.air) player.position.y += sledLift();
  P.squash = Math.max(0, (P.squash || 0) - dt * 4);
  P.wipe = Math.max(0, (P.wipe || 0) - dt * 1.6);
  let roll = (FREE ? clamp(-P.latV * .017, -.14, .14) : clamp(-P.latV * .035, -.22, .22)) + Math.sin(P.wipe * 14) * P.wipe * .4;
  if (!P.air && !P.loop) roll += wallRoll(P.lat, P.z);   // lean with the halfpipe wall
  if (FREE && !P.air) roll += Math.atan((freeBumps(P.lat + .4, P.z) - freeBumps(P.lat - .4, P.z)) / .8) * .7;
  if (lofMode() && !P.air) roll += Math.atan((lofBerm(P.lat + .4, P.z) - lofBerm(P.lat - .4, P.z)) / .8) * .85;
  if (state === 'over') { P.overT += dt; roll = Math.min(1, P.overT * 1.8) * 1.45; }
  if (fin) roll += fin.side * .22 * Math.sin(Math.PI * finEase(fin.k));   // lean back against the skid
  pInner.rotation.z = damp(pInner.rotation.z, roll, 6, dt);
  if (fin && !P.air) { pInner.rotation.y = fin.side * FINISH.turn * finEase(fin.k); pInner.rotation.x = 0; P.spinT = 0; P.missT = 0; }
  else if (P.spinT > 0) { P.spinT = Math.max(0, P.spinT - dt); pInner.rotation.y = (1 - P.spinT / .6) * Math.PI * 2; }
  else if (P.trick && P.air) pInner.rotation.y = -P.trick * Math.min(1, P.airT / .75) * Math.PI * 2;   // a 360 over the lip
  else if (P.loop && P.loop.fall) pInner.rotation.x += dt * 7;
  else if (FREE && P.air && (P.fr.spin >= 0 || P.fr.flip >= 0)) {   // free run tricks
    const e = k => { const t = clamp((P.airT - k) / TRICK_T, 0, 1); return t * t * (3 - 2 * t); };
    pInner.rotation.y = P.fr.spin >= 0 ? -P.fr.dir * e(P.fr.spin) * Math.PI * 2 : 0;
    pInner.rotation.x = P.fr.flip >= 0 ? e(P.fr.flip) * Math.PI * 2 : 0;
    P.frLift = P.fr.flip >= 0 ? Math.sin(e(P.fr.flip) * Math.PI) * .9 : 0;
  }
  else if (P.missT > 0 && !calmMotion()) {   // missed a gate: the sled swings across as it brakes, dips its nose and straightens up again
    const k = 1 - P.missT / MISS_T;
    pInner.rotation.y = P.missSide * (.52 * Math.sin(Math.PI * Math.min(1, k * 1.12)) + .13 * Math.sin(k * 21) * (1 - k));
    pInner.rotation.x = -.15 * Math.sin(Math.PI * Math.min(1, k * 1.7));
  }
  else { pInner.rotation.y = 0; pInner.rotation.x = 0; }   // tangled in the reins
  pInner.position.y = Math.sin(G.T * 22) * .015 * (P.air ? 0 : P.speed / 20) - P.squash * .08 + (FREE && P.air && P.fr.flip >= 0 ? P.frLift : 0);
  if (P.missT > 0) {
    pInner.position.y -= Math.min(0, pInner.rotation.x) * .55;   // the dipped nose stays on top of the snow
    if (!P.air && P.missT > MISS_T - .5) for (let i = 0, n = calmMotion() ? 1 : 2; i < n; i++) {   // snow thrown up ahead of the runners: you see the speed go
      const side = i % 2 ? 1 : -1; wpos(P.lat + side * rand(.55, 1), P.z - rand(.5, 1.4), .08, _a);
      fx.emit(_a.x, _a.y, _a.z, side * rand(1.8, 4.4) + P.missSide * .8, rand(1.4, 3.4), -P.speed * rand(.4, .65), rand(.28, .5), rand(.12, .26), .8);
    }
    P.missT = Math.max(0, P.missT - dt);
  }
  kid.body.rotation.x = -.08 - P.squash * .25 + (P.air ? -.15 : 0) - P.dk * 1.15;
  if (KIDM.pivot) {
    const tw = P.throwAnim > 0 ? Math.sin((1 - P.throwAnim / .28) * Math.PI) : 0;
    KIDM.pivot.rotation.set(kid.body.rotation.x * (HERO.on ? .24 : .95) + .04 - tw * .12 - (P.braking ? .22 : 0), tw * (HERO.on ? .2 : .45), 0);
    if (HERO.on) KIDM.pivot.scale.set(1, 1 - P.dk * .2, 1);   // ducking: he crouches rather than tipping over, so the rope stays in his hands and clear of the sled
    KIDM.pivot.position.y = (HERO.on ? HERO.py : .35) - P.squash * .05 + P.dk * .05;
    if (fin && fin.stopped && !calmMotion()) { const a = G.T - fin.at, f = Math.max(0, 1 - a / 4.5); KIDM.pivot.position.y += Math.abs(Math.sin(a * 6.5)) * .07 * f; KIDM.pivot.rotation.z += Math.sin(a * 6.5) * .07 * f; }   // a happy bounce
  }
  // throw arm
  P.throwCd -= dt;
  if (P.throwAnim > 0) { P.throwAnim -= dt; const k = 1 - P.throwAnim / .28; kid.arms[1].rotation.x = k < .35 ? lerp(1.05, -2.5, k / .35) : lerp(-2.5, 1.4, (k - .35) / .65); kid.ball.visible = k < .35; }
  else { kid.arms[1].rotation.x = damp(kid.arms[1].rotation.x, 1.05, 8, dt); kid.ball.visible = G.ammo > 0 && P.throwCd < 0; }
  { const ch = FEATURES.mega ? clamp(((P.hold || 0) - .3) / .4, 0, 1) : 0; kid.ball.scale.setScalar(1 + ch * 2.8);
    if (ch > 0 && G.ammo >= 3) { kid.arms[1].rotation.x = lerp(1.05, -2.4, ch); kid.ball.visible = true; kid.body.rotation.x -= ch * .12; } }
  aura.visible = G.turboT > 0 || P.rocketT > 0 || P.boostT > 0;
  if (aura.visible) {
    const k = 1 + Math.sin(G.T * 31) * .15; aura.scale.set(2.4 * k, 1.5 * k, 1);
    wpos(P.lat + rand(-.4, .4), P.z + .9, P.h + .3, _a); fx.emit(_a.x, _a.y, _a.z, rand(-1.5, 1.5), rand(.5, 3), rand(4, 10), rand(.3, .6), rand(.12, .25), 1, 3.2, 1.6, .5);
  }
  kid.arms[0].rotation.x = 1.05 + Math.sin(G.T * 3) * .05;
  kid.tail.rotation.x = -(.5 + P.speed * .03) + Math.sin(G.T * 19) * .18 + Math.sin(G.T * 31) * .08;
  kid.tail.rotation.z = Math.sin(G.T * 13) * .12;
  // invulnerability blink
  P.inv -= dt;
  player.visible = !(P.inv > 0 && Math.floor(P.inv * 8) % 2 === 0);
  // blob shadow
  wpos(P.lat, P.z, .04, pBlob.position); pBlob.rotation.y = pathYaw(P.z); pBlob.material.opacity = .35; pBlob.visible = !P.loop;
  pBlob.scale.set(1.3 / (1 + P.h * .3), 1, 2.2 / (1 + P.h * .3));
  // spray
  if (!PICK && !P.air && !P.loop && P.speed > 4) {
    const n = Math.min(FREE ? 10 : 4, 1 + Math.abs(P.latV) * (FREE ? .8 : .25) + P.speed * .04);
    for (let k = 0; k < n; k++) {
      if (Math.random() > .75) continue;
      const side = Math.random() < .5 ? -1 : 1;
      wpos(P.lat + side * .3, P.z + .7, .05, _a);
      fx.emit(_a.x, _a.y, _a.z, side * rand(.5, 2) - P.latV * .25, rand(.8, 2.5), rand(1, 5), rand(.3, .55), rand(.1, .22), .75);
    }
  }
  if (!P.air && P.h > 0 && onRamp) {} // nothing
}

function updateRunners(dt) {
  if (FREE) return;
  for (const r of runners) {
    if (!r.active) continue;
    if (r.state === 'ride') {
      const gap = P.z - r.z, lanes = CTRL.lanes;
      const gt = lanes ? Math.max(14, r.baseGap + Math.sin(G.T * .33 + r.phase) * 4) : G.turboT > 0 ? 0 : r.baseGap + Math.sin(G.T * .33 + r.phase) * 6;
      if (!lanes && G.turboT > 0 && state === 'play' && !(r.ramCd > 0) && Math.abs(r.z - P.z) < 2 && Math.abs(r.lat - P.lat) < 1.6) {
        if (r.boss) { r.ramCd = 1; r.z -= 9; hitRunner(r, { lat: P.lat }, 3); } else koRunner(r, 'MEID NED!', 700);
        if (r.state !== 'ride') continue;
      }
      if (r.ramCd > 0) r.ramCd -= dt;
      let sp = P.speed - (gap - gt) * .9;
      sp = clamp(sp, P.speed * .3, P.speed * 1.5 + 10);
      if (lanes && gap < 12) sp = Math.max(sp, P.speed + (12 - gap) * 2.5);   // the player never catches them
      if (state === 'over') sp = P.speed + 12;
      r.spd = sp; r.z -= sp * dt;
      const prev = r.lat;
      let hop = 0;
      if (lanes) {
        // ride in a lane; keep it while it is clear, change on a slow timer or when something is ahead
        if (r.laneT === undefined) r.laneT = clamp(Math.round(r.lat / laneW(r.z)), -1, 1);
        r.laneCd -= dt;
        const clear = (l, low) => laneClear(l, r.z + 2, r.z - 30, low);
        if (r.laneCd <= 0 || !clear(r.laneT, true)) {
          const taken = runners.filter(o => o !== r && o.active && o.state === 'ride').map(o => o.laneT);
          let opts = [-1, 0, 1].filter(l => clear(l, false));
          if (!opts.length) opts = [-1, 0, 1].filter(l => clear(l, true));
          const near = opts.filter(l => Math.abs(l - r.laneT) <= 1 && !taken.includes(l));
          const pick = near.length ? near : opts;
          if (pick.length && !(r.laneCd > 0 && pick.includes(r.laneT))) r.laneT = pick[(Math.random() * pick.length) | 0];
          r.laneCd = rand(2.5, 4.5);
        }
        r.lat += clamp(damp(r.lat, laneU(r.laneT, r.z), 3.2, dt) - r.lat, -9 * dt, 9 * dt);   // calm lane change, max 9 m/s sideways
        // hop over logs in the lane
        if (!(r.hopT > 0)) for (const c of nearbyChunks(r.z)) for (const o of c.colliders) if (o.log && r.z - o.z > 0 && r.z - o.z < 2.5 && Math.abs(o.u - r.lat) < o.w + .5) r.hopT = .55;
        if (r.hopT > 0) { r.hopT -= dt; hop = Math.sin(Math.PI * (1 - Math.max(0, r.hopT) / .55)) * 1.2; }
      } else {
        let tl = r.lane + Math.sin(G.T * .55 + r.phase) * 3.4;
        const o = obstacleAhead(r.z, r.lat, 1, 16, 1.4);
        if (o) tl = o.u > r.lat ? o.u - o.r - 2.2 : o.u + o.r + 2.2;
        // dodge incoming snowballs a little
        for (const s of snowballs) { const dz = s.z - r.z; if (dz > 0 && dz < 12 && Math.abs(s.lat - r.lat) < 1.2 && Math.random() < dt * 2) r.dodge += (s.lat < r.lat ? 1 : -1) * .9; }
        r.dodge = damp(r.dodge, 0, 1.5, dt);
        const rl = latMax(r.z) - .3; r.lat = damp(r.lat, clamp(tl * zoneK(r.z) + r.dodge, -rl, rl), 2.8, dt);
      }
      r.latV = damp(r.latV || 0, (r.lat - prev) / Math.max(dt, 1e-4), 8, dt);   // smoothed, so the sled never twitches
      r.wob = Math.max(0, r.wob - dt * 2.2);
      placeOnPath(r.root, r.lat, r.z, hop, clamp(-r.latV * .05, -.4, .4)); spLoopOverride(r.root, r.lat, r.z, hop);
      r.trail.push(r.lat, r.z, true, 0);
      r.inner.rotation.z = Math.sin(r.wob * 20) * r.wob * .35 + clamp(-r.latV * .03, -.22, .22) + leanOnWall(r, r.lat, r.z, hop > .05, dt);
      r.person.body.rotation.x = -.1 + Math.sin(G.T * 2 + r.phase) * .04;
      // look back sometimes
      r.person.body.rotation.y = Math.sin(G.T * .9 + r.phase) > .7 ? .8 : 0;
      r.person.arms[0].rotation.x = 1.05 + Math.sin(G.T * 8 + r.phase) * .2;
      r.person.arms[1].rotation.x = 1.05 + Math.cos(G.T * 8 + r.phase) * .2;
      // toss paint buckets
      if (state === 'play') {
        r.toss -= dt;
        if (r.toss <= 0 && gap < 45 && gap > 8) {
          r.toss = r.boss ? rand(1.3, 2.1) : Math.max(2.2, rand(4, 7) - G.wave * .35);
          const it = cratePool.find(c => !c.used);
          let clear = true;   // lane mode: never drop a bucket into an obstacle row, and land it in one lane
          if (CTRL.lanes) { for (const c of nearbyChunks(r.z)) for (const o of c.colliders) if (o.z < r.z + 8 && o.z > r.z - 30) clear = false; for (const g of groomers) if (g.z < r.z + 8 && g.z > r.z - 30) clear = false; }
          const cl = CTRL.lanes ? clamp(Math.round(r.lat / laneW(r.z)), -1, 1) : 0;
          if (FEATURES.buckets && it && clear) { it.used = true; it.m.visible = true; crates.push({ it, u: CTRL.lanes ? laneU(cl, r.z) : r.lat, z: r.z + 1, h: 1.4, vz: sp - 7, vh: 3, vl: CTRL.lanes ? 0 : rand(-1.5, 1.5), spin: rand(4, 8), ground: false }); r.person.arms[1].rotation.x = -2; }
        }
      }
      r.flash = Math.max(0, r.flash - dt);
      if (state === 'play') { r.talk -= dt; if (r.talk <= 0 && gap < 36 && gap > 6) { r.talk = rand(5, 9); say(o => wpos(r.lat, r.z, 2.6, o), line('taunt'), 2, r); } }
      for (const c of nearbyChunks(r.z)) for (const ic of c.ices) {
        if (!ic.hit.has(r.id) && ((r.lat - ic.u) / ic.rx) ** 2 + ((r.z - ic.z) / ic.rz) ** 2 < 1) {
          ic.hit.add(r.id); r.slip = 1.1; sfx('slip');
          if (state === 'play') {
            r.hp--; G.chain++; G.chainT = 3;
            if (r.hp <= 0) { koRunner(r, 'SKLI-K.O.!', 650); }
            else { addScore(140, wpos(r.lat, r.z, 1.8), 'SKLI!', 'blue'); say(o => wpos(r.lat, r.z, 2.6, o), line('slip'), 1.6, r); }
          }
        }
      }
      if (r.slip > 0) { r.slip -= dt; r.inner.rotation.y = (1 - Math.max(0, r.slip) / 1.1) * Math.PI * 2; r.lat += Math.sin(r.slip * 6) * dt * 3; if (r.slip <= 0) r.inner.rotation.y = 0; }
      if (r.z > P.z + 25) freeRunner(r); // left behind (shouldn't happen)
    } else if (r.state === 'ko') {
      r.koT += dt; r.koV = damp(r.koV, 0, 1.2, dt); r.z -= r.koV * dt;
      r.lat = clamp(r.lat + r.koSpin * dt * .4, -LAT_MAX - 1, LAT_MAX + 1);
      placeOnPath(r.root, r.lat, r.z, 0, r.koT * r.koSpin);
      if (r.koT > 4) r.root.visible = r.blob.visible = false;
      if ((r.koT > 4 || r.z > P.z + 15) && !debris.some(d => d.owner === r && d.kind === 'person')) freeRunner(r);
    }
    wpos(r.lat, r.z, .04, r.blob.position); r.blob.rotation.y = pathYaw(r.z) + (r.state === 'ko' ? r.koT * r.koSpin : 0);
  }
  if (state !== 'title' && !runners.some(r => r.active && r.state === 'ride')) {
    if (!G.waveT && state === 'play') { G.score += 300 * SAVE.lvl; G.ammo = Math.min(G.ammoMax, G.ammo + 6); pop('BØLGE RYDDET! +' + 300 * SAVE.lvl, wpos(P.lat, P.z - 6, 3), 'gold'); }
    G.waveT += dt;
    if (G.waveT > 3 && state === 'play') { G.waveT = 0; spawnWave(false); }
  } else G.waveT = 0;
  if (state === 'title' && !runners.some(r => r.active)) spawnWave(true);
}

function updatePins(dt) {
  for (let i = pins.length - 1; i >= 0; i--) {
    const pn = pins[i], it = pn.it; pn.t += dt;
    if (pn.state === 'stand') {
      if (!pn.said && state === 'play' && P.z - pn.z < 30) { pn.said = true; if (Math.random() < .55) say(o => wpos(pn.u, pn.z, 2.9, o), line('pin'), 1.6, pn); }
      placeOnPath(it.g, pn.u, pn.z, 0, Math.PI);
      const wave = Math.sin(pn.t * 9);
      it.p.arms[0].rotation.set(0, 0, -2.4 + wave * .35); it.p.arms[1].rotation.set(0, 0, 2.4 - wave * .35);
      it.p.body.rotation.z = Math.sin(pn.t * 4.5) * .06;
      it.p.legs[0].rotation.x = it.p.legs[1].rotation.x = 0;
      it.p.root.position.y = .98 + Math.abs(Math.sin(pn.t * 9)) * .06;
    } else if (pn.state === 'fall') {
      pn.fall = Math.min(1, pn.fall + dt * 4);
      placeOnPath(it.g, pn.u, pn.z, 0, Math.PI);
      it.p.root.rotation.x = -pn.fall * (Math.PI / 2 - .1) * (1 + Math.sin(pn.fall * 9) * .05 * (1 - pn.fall));
      it.p.root.position.y = .98 - pn.fall * .75;
      it.p.arms[0].rotation.z = -2.8; it.p.arms[1].rotation.z = 2.8;
    } else if (pn.state === 'fly') {
      pn.vz = damp(pn.vz, 0, .6, dt); pn.z -= pn.vz * dt; pn.u += pn.vl * dt; pn.vh -= 22 * dt; pn.h = Math.max(0, pn.h + pn.vh * dt);
      placeOnPath(it.g, pn.u, pn.z, pn.h, Math.PI + pn.t * 3);
      it.p.root.rotation.x = -pn.t * pn.spin; it.p.root.rotation.z = pn.t * 2;
      it.p.arms[0].rotation.z = -2 - Math.sin(pn.t * 30) * .6; it.p.arms[1].rotation.z = 2 + Math.sin(pn.t * 30) * .6;
      if (pn.h <= 0 && pn.vh < 0) { pn.vh = Math.abs(pn.vh) * .35; pn.vl *= .5; if (pn.vh > 2) fx.burst(wpos(pn.u, pn.z, .1), 12, 3, .5, .5, 1.5); }
    }
    wpos(pn.u, pn.z, .04, it.blob.position); it.blob.visible = pn.h < 3;
    // player collision
    if (pn.state === 'stand' && state === 'play' && Math.abs(pn.z - P.z) < 1.2 && Math.abs(pn.u - P.lat) < 1.15 && P.h < 2.2) bowlPin(pn, false);
    if (state === 'title' && pn.state === 'stand' && Math.abs(pn.z - P.z) < 1.2 && Math.abs(pn.u - P.lat) < 1.15) { pn.state = 'fly'; pn.vz = P.speed + 4; pn.vh = 10; pn.vl = 4; pn.spin = 10; pn.t = 0; }
    if (pn.z > P.z + (CTRL.lanes && pn.state !== 'stand' ? 3 : 14) || pn.t > 30 && pn.state !== 'stand') { freePin(pn); pins.splice(i, 1); }
  }
}

function updatePickups(dt) {
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i]; p.t += dt;
    if (p.h > 0 || p.vh) { p.vh -= 18 * dt; p.h += p.vh * dt; if (p.h <= 0) { p.h = 0; p.vh = 0; } }
    const bob = .35 + Math.sin(p.t * 3) * .12;
    placeOnPath(p.it.g, p.u, p.z, p.h + bob);
    p.it.m.rotation.y = p.t * 2.2;
    if (P.magT > 0 && p.type === 'gift' && state === 'play') { const dz = p.z - P.z, du = p.u - P.lat; if (dz < 1 && dz > -16 && Math.abs(du) < 9) { const k = Math.min(1, dt * 7); p.u -= du * k; p.z -= (dz + .2) * k; } }
    if (Math.abs(p.z - P.z) < 1.4 && Math.abs(p.u - P.lat) < 1.4 && P.h < 3 && state === 'play') {
      const at = wpos(p.u, p.z - 2, 2);
      if (p.type === 'ammo' && FREE) giveBalls(SNOWFIGHT.pile, at);
      else if (p.type === 'ammo') { G.ammo = Math.min(G.ammoMax, G.ammo + 10); pop('+10 SNØBALLER', at, 'small blue'); }
      else if (p.type === 'heart') { if (G.danger > 0) { G.danger = 0; pop('KAKAO! Vakta gir opp', at, 'small'); } else pop('KAKAO!', at, 'small'); G.score += 100 * SAVE.lvl; }
      else if (p.type === 'rocket' || p.type === 'magnet') startPower(p.type);
      else { G.score += 100 * mult() * SAVE.lvl; G.gifts += 5; addTurbo(.06); track('gifts', 5); pop('+5 GAVER', at, 'small gold'); }
      sfx(p.type === 'gift' ? 'gave' : 'pickup'); buzz(8);
      fx.burst(wpos(p.u, p.z, .6), 14, 2.5, .5, .35, 2, p.type === 'gift' ? [1, .85, .5] : undefined);
      p.it.used = false; p.it.g.visible = false; pickups.splice(i, 1); continue;
    }
    if (p.z > P.z + 12) { p.it.used = false; p.it.g.visible = false; pickups.splice(i, 1); }
  }
}

function updateCrates(dt) {
  for (let i = crates.length - 1; i >= 0; i--) {
    const c = crates[i];
    c.z -= c.vz * dt; c.u = clamp(c.u + c.vl * dt, -latMax(c.z), latMax(c.z));
    if (!c.ground) { c.vh -= 20 * dt; c.h += c.vh * dt; if (c.h <= 0) { c.h = 0; c.ground = true; c.vl *= .3; fx.burst(wpos(c.u, c.z, .2), 10, 2, .4, .4, 1); } }
    else { c.vz = damp(c.vz, 0, 2.5, dt); c.spin = damp(c.spin, 0, 3, dt); }
    placeOnPath(c.it.m, c.u, c.z, c.h, G.T * c.spin);
    c.it.m.rotation.z = c.ground ? Math.PI / 2 : G.T * c.spin;
    if (state === 'play' && c.z - P.z > -1 && c.z - P.z < .45 && Math.abs(c.u - P.lat) < .95 && P.h < .9) {
      crashPlayer({ u: c.u }, 'malingspann'); c.it.used = false; c.it.m.visible = false; crates.splice(i, 1); continue;
    }
    if (c.z > P.z + 10) { c.it.used = false; c.it.m.visible = false; crates.splice(i, 1); }
  }
}

function updateSnowballs(dt) {
  outer: for (let i = snowballs.length - 1; i >= 0; i--) {
    const s = snowballs[i];
    s.z -= s.vz * dt; s.lat += s.vl * dt; s.vh -= 12 * dt; s.h += s.vh * dt; s.life -= dt;
    const kill = () => { s.it.used = false; s.it.m.visible = false; snowballs.splice(i, 1); };
    for (const c of crossers) if (Math.abs(s.z - c.z) < 1.4 && Math.abs(s.lat - c.u) < 1.3 && s.h < 2.4) { startle(c); fx.burst(wpos(s.lat, s.z, s.h), 10, 2, .4, .35, 1); kill(); continue outer; }
    for (const g of groomers) if (Math.abs(s.z - g.z) < 2.6 && Math.abs(s.lat - g.u) < 1.3 && s.h < 2.8) { fx.burst(wpos(s.lat, s.z, s.h), 10, 2, .4, .35, 1); kill(); continue outer; }
    for (const tr of traps) if (tr.state === 'armed' && Math.abs(s.z - tr.z) < 1.7 && Math.abs(s.lat - tr.lu) < 2 && s.h > 3.6 && s.h < 6.6) {
      tr.state = 'fall'; tr.t = 0; tr.vy = 0; sfx('crack'); fx.burst(wpos(tr.lu, tr.z, 5.2), 20, 2.5, .6, .5, 1); kill(); continue outer;
    }
    if (s.fw && fightHit(s)) { kill(); continue outer; }
    for (const r of runners) if (r.active && r.state === 'ride' && Math.abs(s.z - r.z) < 1.4 && Math.abs(s.lat - r.lat) < 1.1 && s.h > .2 && s.h < 2.8) { hitRunner(r, s); kill(); continue outer; }
    for (const pn of pins) if (pn.state === 'stand' && Math.abs(s.z - pn.z) < 1 && Math.abs(s.lat - pn.u) < .85 && s.h < 2.7) { bowlPin(pn, true); kill(); continue outer; }
    for (let j = crates.length - 1; j >= 0; j--) { const c = crates[j];
      if (Math.abs(s.z - c.z) < 1 && Math.abs(s.lat - c.u) < .8 && s.h < 1.6) {
        const p = wpos(c.u, c.z, .6); addScore(40, p, 'KNUST!', 'blue'); sfx('smash');
        fx.burst(p, 16, 3, .5, .4, 2, [.85, .25, .2]);
        c.it.used = false; c.it.m.visible = false; crates.splice(j, 1); kill(); continue outer; } }
    if (s.h <= 0 || s.life <= 0) { if (s.h <= 0) { fx.burst(wpos(s.lat, s.z, .1), 8, 1.6, .4, .35, 1); if (GFX) GFX.impact(wpos(s.lat, s.z, .1), .45, s.lat, s.z); } kill(); continue; }
    wpos(s.lat, s.z, s.h, s.it.m.position);
  }
}

function updateDebris(dt) {
  for (let i = debris.length - 1; i >= 0; i--) {
    const d = debris[i]; d.t += dt;
    if (d.stuck) {
      d.st += dt;
      wpos(d.u, d.z, -.12, d.obj.position);
      const w = Math.sin(d.st * 17) * .26 * Math.max(.2, 1 - d.st * .25);
      d.obj.rotation.set(Math.PI / 2 + .62, pathYaw(d.z) + d.yaw, w, 'YXZ');
      if (d.stars) { d.stars.visible = true; wpos(d.u, d.z, 1.5, d.stars.position); d.stars.rotation.y = d.st * 4.5; }
    } else {
      d.vz = damp(d.vz, 0, .5, dt); d.z -= d.vz * dt; d.u = clamp(d.u + d.vl * dt, -12, 12); d.vh -= 20 * dt; d.h += d.vh * dt;
      const floor = d.kind === 'hat' ? .12 : .3;
      if (d.h < floor) {
        d.h = floor;
        if (d.kind === 'person' && d.t > .3) {
          d.stuck = true; d.st = 0; d.yaw = rand(-.7, .7); d.obj.rotation.order = 'YXZ';
          const pp = wpos(d.u, d.z, .4); fx.burst(pp, 46, 4.5, 1, .75, 3.5); if (GFX) GFX.impact(pp, 1.4, d.u, d.z); sfx('flump'); G.shake = Math.max(G.shake, .3);
          pop('PLUMP!', wpos(d.u, d.z, 1.2), 'blue');
        } else if (d.vh < -2) { d.vh = -d.vh * .35; fx.burst(wpos(d.u, d.z, .1), 10, 2.5, .5, .45, 1.5); } else { d.vh = 0; d.vl *= .9; }
        d.rx *= .7; d.rz *= .7;
      }
      wpos(d.u, d.z, d.h, d.obj.position);
      if (!d.stuck) d.obj.rotation.set(d.t * d.rx, pathYaw(d.z), d.t * d.rz);
    }
    if (d.t > 8 || d.z > P.z + (CTRL.lanes ? 4 : 16)) { debris.splice(i, 1); d.done && d.done(); }
  }
}

function updateTraps(dt) {
  for (let i = traps.length - 1; i >= 0; i--) {
    const tr = traps[i], it = tr.it; tr.t += dt;
    if (tr.state === 'armed') { it.gl.material.opacity = .55 + Math.sin(G.T * 6 + tr.z) * .35; it.br.rotation.z = Math.sin(G.T * 1.3 + tr.z) * .012; }
    else if (tr.state === 'fall') {
      it.br.rotation.z = Math.sin(tr.t * 30) * .08 * Math.max(0, 1 - tr.t * 2) + .04;
      it.gl.visible = false;
      tr.vy -= 26 * dt; tr.fy += tr.vy * dt; it.lump.position.y = tr.fy; it.lump.rotation.z += dt * 2;
      if (tr.fy <= .35) {
        tr.state = 'done'; it.lump.position.y = .1; it.lump.scale.set(1.5, .45, 1.4); it.lump.rotation.z = 0;
        const p = wpos(tr.lu, tr.z, .6); fx.burst(p, 70, 6, 1.1, .9, 3.5); if (GFX) GFX.impact(p, 1.8, tr.lu, tr.z); sfx('avalanche'); G.shake = Math.max(G.shake, .45); buzz(30);
        let any = false;
        for (const r of runners) if (r.active && r.state === 'ride' && Math.abs(r.z - tr.z) < 5 && Math.abs(r.lat - tr.lu) < 3.4) { any = true; koRunner(r, 'SNØRAS!', 900); }
        for (const pn of pins) if (pn.state === 'stand' && Math.abs(pn.z - tr.z) < 5 && Math.abs(pn.u - tr.lu) < 3.4) { any = true; bowlPin(pn, true); }
        if (!any) pop('BOMMET!', wpos(tr.lu, tr.z, 2.5), 'small blue');
        if (state === 'play' && Math.abs(P.z - tr.z) < 2.2 && Math.abs(P.lat - tr.lu) < 2.4 && P.h < 2) crashPlayer({ u: tr.lu }, 'snøras');
      }
    }
    if (tr.z > P.z + 25) { it.used = false; it.g.visible = false; it.br.rotation.z = 0; traps.splice(i, 1); }
  }
  // you slide on ice too: steering goes floaty for a moment
  P.ice = Math.max(0, (P.ice || 0) - dt);
  for (const c of nearbyChunks(P.z)) for (const ic of c.ices) {
    if (((P.lat - ic.u) / ic.rx) ** 2 + ((P.z - ic.z) / ic.rz) ** 2 < 1 && !P.air) { if (!ic.pl) { ic.pl = true; sfx('slip'); } P.ice = .7; }
  }
}

const GBOT = URLP.bot && !URLP.headless ? newBot(URLP.bot) : null;
function gameBotTick() {
  if (!GBOT || state !== 'play') return;
  const view = [];
  for (const c of nearbyChunks(P.z - 30)) for (const o of c.colliders) { const dz = P.z - o.z; if (dz > -2 && dz < PHYS.sight) view.push({ key: o, z: o.z, lanes: lanesCovered(o.u, o.w || o.r, o.z), kind: o.block ? 'B' : o.log ? 'L' : o.duck ? 'H' : 'B' }); }
  for (const c of [chunkMap.get(Math.floor(-P.z / CH) + 2)]) if (c) for (const o of c.colliders) { const dz = P.z - o.z; if (dz > -2 && dz < PHYS.sight && !view.some(v => v.key === o)) view.push({ key: o, z: o.z, lanes: lanesCovered(o.u, o.w || o.r, o.z), kind: o.block ? 'B' : o.log ? 'L' : o.duck ? 'H' : 'B' }); }
  for (const g of groomers) { const dz = P.z - g.z; if (dz > -3 && dz < PHYS.sight + 3) view.push({ key: g, z: g.z + 2.9, zEnd: g.z - 2, lanes: [g.lane], kind: 'B', vrel: g.moving && dz < 80 && g.z - g.z0 < g.maxRun ? g.v : 0 }); }
  for (const m of machines) { const dz = P.z - m.z; if (dz > -40 && dz < PHYS.sight + 3) { const mv = machineView(m, P); if (mv) view.push(mv); } }
  for (const t of teams) { const dz = P.z - t.z; if (dz > -PHYS.teamLen - 2 && dz < PHYS.sight + (t.intro ? GRAM.rWarnIntro : GRAM.rWarn) * P.speed * (1 + PHYS.REINDEER_SPEED_FACTOR)) view.push({ key: t, heard: true, z: t.z, zEnd: t.z - PHYS.teamLen - 1, lanes: [t.lane], kind: 'B', vrel: t.active ? PHYS.REINDEER_SPEED_FACTOR * P.speed : 0 }); }
  botThink(GBOT, { lane: P.lane, z: P.z, v: P.speed, air: P.air, duck: P.duck, now: G.T, laneMoving: false }, view, { lane: laneTo, jump, duck });
}
function checkCollisions() {
  groomerHit(); trafficHit(); crosserHit(); machineHit();
  for (const c of nearbyChunks(P.z)) for (const o of c.colliders) {
    const hw = o.w || o.r, du = Math.abs(o.u - P.lat); markSeen(o);
    if (!o.sm && obstacleHits(o, pState())) {
      if (G.turboT > 0) { o.sm = o.np = true; crashPlayer(o); }
      else if (P.inv <= 0) { o.np = true; crashPlayer(o); return; }
    }
    if (!o.np && P.z < o.z - o.r - .6 && P.z > o.z - o.r - 4) {
      o.np = true;
      if (P.inv <= 0 && G.turboT <= 0) { if (du < hw + .45) nearMiss(o.duck ? 'DUKKET!' : 'HOPPET OVER!', 80); else if (!CTRL.lanes && du < hw + 1.5) nearMiss('NÆRE PÅ!', 50); }
    }
  }
}

function updateLights() {
  if (state === 'title' && SPL.ok && !PICK) {
    for (let i = 0; i < NLAMP; i++) { const l = lampLights[i], s = SPL.lights[i];
      if (s) { l.position.copy(s.p); l.intensity = s.i; l.color.setHex(s.c); snowU.uLamps.value[i].copy(s.p).setY(s.p.y - 1.6); } else { l.intensity = 0; snowU.uLamps.value[i].set(0, -1e4, 0); } }
    kidFill.position.set(SPL.c.x, SPL.c.y + .5, SPL.c.z + 9); return;
  }
  const L = [];
  for (const c of nearbyChunks(P.z - 20)) for (const b of c.lamps) { const dz = P.z - b.z; if (dz > -12 && dz < 70) L.push(b); }
  for (const c of [chunkMap.get(Math.floor(-P.z / CH) + 2)]) if (c) for (const b of c.lamps) { const dz = P.z - b.z; if (dz > -12 && dz < 70 && !L.includes(b)) L.push(b); }
  L.sort((a, b) => Math.abs(P.z - a.z - 15) - Math.abs(P.z - b.z - 15));
  for (let i = 0; i < NLAMP; i++) {
    const l = lampLights[i];
    if (L[i]) {
      const tor = L[i].torch; l.position.copy(L[i]); l.position.y -= tor ? 0 : .3;
      l.intensity = tor ? 30 * (.82 + .12 * Math.sin(G.T * 19 + L[i].z) + .08 * Math.sin(G.T * 33 + L[i].x)) : 62;
      l.color.setHex(tor ? 0xff7f32 : 0xffa456);
      snowU.uLamps.value[i].copy(L[i]).setY(L[i].y - (tor ? .8 : 1.6)); }
    else { l.intensity = 0; snowU.uLamps.value[i].set(0, -1e4, 0); }
  }
  wpos(P.lat, P.z + 2.2, 2.4, kidFill.position);
}

const _shake = new THREE.Vector3();
let onSplashNow = false;
function updateCamera(dt, rdt) {
  const portrait = camera.aspect < .8;
  let back = portrait ? 7.0 : 5.9, up = portrait ? 3.0 : 2.45;
  if (tsMode()) { up += portrait ? 1.15 : .8; back += portrait ? .8 : .4; }   // on the road: high enough to see its edges and over the parapets
  { const ck = clamp((14 - chaser.gap) / 10, 0, 1); back += ck * 2.6; up += ck * 1.9; }   // pull back so the park keeper fits in below you
  if (G.intro > 0) { G.intro -= rdt; const k = Math.pow(clamp(G.intro / 2.6, 0, 1), 2.2); back += k * 46; up += k * 34; }
  const cz = P.z + back;
  G.camH = damp(G.camH || 0, P.rocketT > 0 ? P.h : P.big ? Math.max(0, P.big.hp) * .9 : P.h * .55, 3, dt);   // follow the rocket all the way up, so the kid stays in the lower third
  const fk = FREE ? .96 : .72, tx = cx(cz) + P.lat * fk, ty = gY(P.lat * fk, cz) - Math.min(0, spH(P.lat * fk, cz, false)) + up + G.camH;   // the camera does not dive into the creek
  if (camInit) { camPos.set(tx, ty, cz); camInit = false; }
  camPos.x = damp(camPos.x, tx, 7, dt); camPos.y = damp(camPos.y, ty, 6, dt); camPos.z = cz;
  // free run: the camera sticks to the winding track and only eases the sideways steering, or fast turns leave the sled outside a phone screen
  if (FREE) {
    G.camU = damp(G.camU || 0, P.lat, 14, dt);
    G.camY = damp(G.camY ?? ty - cy(cz), ty - cy(cz), 6, dt); camPos.y = cy(cz) + G.camY;   // same for the height: Tirol is so steep that a lagging camera ends up metres too high
  }
  const lk = FREE ? .98 : .9; wpos(P.lat * lk, P.z - 10, .6 + G.camH * .9, _b); _b.y -= Math.min(0, spH(P.lat * lk, P.z - 10, false));
  camLook.lerp(_b, camLook.lengthSq() ? 1 - Math.exp(-(FREE ? 30 : 12) * dt) : 1);
  if (FREE) {   // camera, sled and the point you look at on one straight line, however sharply the track bends
    const px = cx(P.z), far = niMode() || gwMode() || lofMode() || flMode() || hoppMode() || tsMode() || zmMode() || dlMode() ? 19 : 10, ax = px + (cx(P.z - far) - px) * 10 / far;   // looking further ahead shows where the track is going
    G.camYaw = damp(G.camYaw || 0, state === 'play' ? clamp(Math.atan2(P.latV, Math.max(10, P.speed)) * .55, -.26, .26) : 0, 3.5, dt);
    const k = Math.tan(G.camYaw);                       // the view turns into the corner, round the sled
    camPos.x = px + G.camU - (ax - px) * back / 10 - k * back; camLook.x = ax + G.camU + k * 10;
  }
  // Hoppbakken: on the big jumps the camera lifts off with you, so you stay in the picture and see where you will land
  const flying = hoppMode() || tsMode() ? !!P.hj : (niMode() || gwMode() || flMode() || zmMode() || dlMode()) && P.air && P.h > 1.4;   // the big jumps, and Fløyen's steep drops
  G.jumpCam = niMode() || gwMode() || hoppMode() || flMode() || tsMode() || zmMode() || dlMode() ? damp(G.jumpCam || 0, flying ? 1 : 0, flying ? 8 : 3, dt) : 0;
  if (G.jumpCam > .002) {
    const py = gY(P.lat, P.z) + P.h, back_ = camPos.z - P.z;
    camPos.y = lerp(camPos.y, Math.max(py + up * (back_ / back) * .95, gY(P.lat * fk, camPos.z) + up * .6), G.jumpCam);
    camLook.y = lerp(camLook.y, py - 1.1, G.jumpCam);
  }
  if (hoppMode() && RACE) for (const r of RC.rivals) {   // a rival right behind you would fill the screen while you fly: leave it out for that moment
    const behind = r.z - P.z, hide = G.jumpCam > .15 && behind > 1.2 && behind < 11 && Math.abs(r.u - P.lat) < 3.5;
    if (r.root) r.root.visible = !hide; if (r.blob) r.blob.visible = !hide;
  }
  G.finK = damp(G.finK || 0, fin ? 1 : 0, 2.1, rdt);
  if (fin && G.finK > .001) {
    const k = G.finK, wide = camera.aspect > 1, dist = portrait ? 5.7 : wide ? 4.4 : 5.1, high = portrait ? 1.95 : wide ? 1.6 : 1.8;
    const zc = P.z + lerp(back, dist, k), py = gY(P.lat, P.z) + P.h;
    camPos.set(lerp(camPos.x, cx(P.z) + P.lat * .9, k), lerp(camPos.y, py + high, k), zc);
    // where the rider should sit in the picture: high up on a phone (the result comes below), to the right on a wide screen (the result comes to the left)
    const tf = Math.tan(camera.fov * Math.PI / 360), ny = wide ? .02 : .34, nx = wide ? .3 : 0, away = zc - P.z;
    const pitch = Math.atan2(py + .85 - camPos.y, away) - Math.atan(ny * tf);
    _b.set(cx(P.z) + P.lat - nx * tf * camera.aspect * away, camPos.y + Math.tan(pitch) * away, P.z);
    camLook.lerp(_b, k);
  }
  updateBend();
  if (BEND.on.value && !PICK && !fin) {   // look into the bend: at the point of the road a little way ahead
    const t = tsPlace(P.lat * .8, -P.z + 13, _b); camLook.x = lerp(camLook.x, t.x, .8); camLook.z = lerp(camLook.z, t.z, .8); camLook.y += window.__lookUp || 0;   // (__lookUp is for tests: look up at the viaduct)
    const c = tsPlace(P.lat * .92, -P.z - back, _a); camPos.x = c.x; camPos.z = c.z;   // behind the sled along the bend, not along the straight line
  }
  if (PICK) pickCamera(dt, portrait);
  updatePickLamps();
  G.shake = Math.max(0, G.shake - rdt * 1.6);
  const sk = G.shake * G.shake;
  const camK = GFX && GFX.on ? GFX.C.s.shake : 1;
  if (GFX && GFX.on) _shake.set((Math.sin(G.T * 61) + Math.sin(G.T * 97 + 2)) * .28 * sk * camK, (Math.sin(G.T * 71 + 1) + Math.sin(G.T * 113)) * .28 * sk * camK + GFX.land * .55 * camK, 0);   // smooth shake + a dip when you land
  else _shake.set((Math.random() - .5) * sk, (Math.random() - .5) * sk, 0);
  camera.position.copy(camPos).add(_shake);
  if (GFX && GFX.on && state !== 'title') {
    const hum = clamp((P.speed - 24) / 14, 0, 1) * camK * (P.air ? .2 : 1); camera.position.x += Math.sin(G.T * 43) * .008 * hum; camera.position.y += Math.sin(G.T * 53 + 1) * .010 * hum;
    const cu = camera.position.x - cx(camera.position.z), flr = gYT(cu, camera.position.z) + .9; if (camera.position.y < flr) camera.position.y = flr;      // never inside a snow bank
    G.lookU = damp(G.lookU || 0, clamp(P.latV * .05, -.7, .7), 5, dt); camLook.x += G.lookU * .12;                                                      // look where you are going
  }
  camera.lookAt(camLook);
  if (!PICK) camera.rotation.z += (clamp(-P.latV * .004, -.04, .04) * (FREE ? .35 : 1) + clamp((P.kap || 0) * P.speed * P.speed * .0022, -.07, .07)) * (camK < 1 ? .25 + .75 * camK : 1);
  if (GFX && GFX.on) { G.tilt = damp(G.tilt || 0, clamp(-P.latV * .0035, -.035, .035) * (FREE ? .35 : 1), 6, rdt); camera.rotation.z += G.tilt * camK; }
  G.loopK = damp(G.loopK || 0, P.loop ? 1 : 0, P.loop ? 6 : 3, rdt);
  if (G.loopK > .005 && G.loopS && G.loopS.tab) {      // the loop: the camera rides round it just behind you, like a roller coaster
    const T = G.loopS.tab, k = G.loopK * G.loopK * (3 - 2 * G.loopK), dist = P.loop && !P.loop.fall ? P.loop.dist : P.loop ? T.total * .2 : T.total;
    spLoopAt(T, Math.max(0, dist - 7)); _a.copy(_lq).addScaledVector(_ls, P.lat * .5).addScaledVector(_lu, 3.1); const cu = _lu.clone();
    spLoopAt(T, Math.min(T.total, dist + 3)); _b.copy(_lq).addScaledVector(_ls, P.lat).addScaledVector(_lu, .7);
    camera.position.lerp(_a, k); camera.up.copy(UP).lerp(cu, k).normalize(); camera.lookAt(_b.lerp(camLook, 1 - k)); camera.up.copy(UP);
  }
  G.fovK = damp(G.fovK || 0, GFX && GFX.on && (G.turboT > 0 || P.rocketT > 0 || P.boostT > 0 || (P.spBoost || 0) > 1) ? 1 : 0, 4, rdt);
  const fov = PICK ? PICK_CAM[pickShape(portrait)].fov : (portrait ? 70 : 58) + clamp((P.speed - 18) * .5, 0, 16) * (camK < 1 ? .4 + .6 * camK : 1) + G.fovK * 5 * camK;
  if (Math.abs(camera.fov - fov) > .01) { camera.fov = damp(camera.fov, fov, 3, dt); camera.updateProjectionMatrix(); updateScale(); }
  const onSplash = state === 'title' && SPL.ok && !PICK;
  if (onSplash) splashCam(rdt);
  if (onSplash !== SPL.on) {   // the poster has its own sky and mountains: hide the game's while it is up
    SPL.on = onSplash; if (onSplash) { SPL.hold = 0; SPL.ready = splashReady(); if (SPL.ready) posterReplay(); else document.body.classList.add('holding'); }
    sky.visible = !onSplash; if (onSplash) skyline.visible = cityGlow.visible = false; else if (!PICK) { skyline.visible = !LV.theme; cityGlow.visible = true; }
    if (!onSplash && !(GFX && GFX.on) && SPL.keep) { hemiL.color.copy(SPL.keep.hc); hemiL.groundColor.copy(SPL.keep.hg); hemiL.intensity = SPL.keep.hi; moon.color.copy(SPL.keep.mc); moon.intensity = SPL.keep.mi; renderer.toneMappingExposure = SPL.keep.ex; }
    if (onSplash && !(GFX && GFX.on)) SPL.keep = { hc: hemiL.color.clone(), hg: hemiL.groundColor.clone(), hi: hemiL.intensity, mc: moon.color.clone(), mi: moon.intensity, ex: renderer.toneMappingExposure };
  }
  document.body.classList.toggle('art-on', onSplash && !!SV().art);
  if (onSplash) { mtnGroup.visible = false; if (GFX && GFX.sky) GFX.sky.poster = POSTER_LIGHT; else { hemiL.color.setHex(POSTER_LIGHT.hemi); hemiL.groundColor.setHex(POSTER_LIGHT.gnd); hemiL.intensity = POSTER_LIGHT.hi; moon.color.setHex(POSTER_LIGHT.key); moon.intensity = POSTER_LIGHT.ki; } }
  else if (GFX && GFX.sky) GFX.sky.poster = null;
  onSplashNow = onSplash; snowfall.visible = !onSplash; if (onSplash && POSTER_LIGHT.bloom) bloom.strength = POSTER_LIGHT.bloom;   // the shop's lens snow overlay takes over on the title screen
  // sky follows
  sky.position.copy(camera.position);
  if (ESB.root) {
    ESB.root.visible = LV.id === 'park' && !PICK && !onSplash; ESB.root.position.set(camera.position.x * .9, camera.position.y - 128, camera.position.z - 540);
    for (const m of ESB.mats) if (m.userData.sh) m.userData.sh.uniforms.uBase.value = ESB.root.position.y + ESB.base;
  }
  updateMountains(); updateHoppFar(); updateFreeFar(); updateFloyenFar(dt); updateTsFar(dt); updateZermattFar(dt); updateGrindelFar(dt); updateNisekoFar(dt); updateDolomitteneFar(dt); updateLofFar(dt); updateTirolFar(dt);
  skyline.position.set(camera.position.x * .9, camera.position.y + LV.bdY, camera.position.z - (LV.bdDist || 600));
  cityGlow.position.set(camera.position.x * .9, camera.position.y - 60, camera.position.z - 560);
  if (onSplash) moon.target.position.copy(SPL.c); else wpos(P.lat * .5, P.z - 6, 0, moon.target.position);
  moon.position.copy(moon.target.position).add(onSplash ? SPL_MOON : MOON_OFF);
  if (hoppMode()) moon.position.z = moon.target.position.z + Math.abs(MOON_OFF.z) * .55;   // the floodlights shine from behind you: you can see the sled and the rider
  if (PICK) moon.position.z = moon.target.position.z - Math.abs(MOON_OFF.z) * 1.1;   // light from the camera's side: faces you can see on a hill with no lamps
  sky.material.uniforms.uTime.value = G.T;
  grade.uniforms.uSpeed.value = damp(grade.uniforms.uSpeed.value, state === 'play' ? clamp((P.speed - 24) / 14, 0, 1) : 0, 3, rdt);
  grade.uniforms.uHit.value = Math.max(0, P.inv - 1.1) * 1.4 * (state === 'play' ? 1 : 0);
  grade.uniforms.uTime.value = (G.T % 600);
  bloom.strength = .62 + grade.uniforms.uSpeed.value * .12 + (G.slowT > 0 ? .25 : 0);
}

/* ================================================================
   Post-processing: bloom -> ACES -> film grade (vignette, grain, speed blur, CA)
================================================================ */
let usePost = true;
const composerRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: (isTouch || IS_IOS) ? 0 : 4 });
const composer = new EffectComposer(renderer, composerRT);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), .62, .55, .92);
// sanitize: a single NaN/Inf pixel would otherwise be smeared into black blocks by the blur chain
bloom.materialHighPassFilter.fragmentShader = bloom.materialHighPassFilter.fragmentShader.replace(
  'vec4 texel = texture2D( tDiffuse, vUv );',
  'vec4 texel = texture2D( tDiffuse, vUv ); if (any(isnan(texel)) || any(isinf(texel))) texel = vec4(0.); texel = clamp(texel, 0., 40.);');
bloom.materialHighPassFilter.needsUpdate = true;
bloom.compositeMaterial.uniforms.bloomTintColors.value = [new THREE.Vector3(1, .97, .92), new THREE.Vector3(1, .9, .78), new THREE.Vector3(1, .8, .62), new THREE.Vector3(1, .72, .5), new THREE.Vector3(.95, .62, .42)];
composer.addPass(bloom);
composer.addPass(new OutputPass());
const grade = new ShaderPass({
  uniforms: { tDiffuse: { value: null }, uRes: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 }, uSpeed: { value: 0 }, uAspect: { value: 1 }, uHit: { value: 0 } },
  vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uRes; uniform float uTime,uSpeed,uAspect,uHit; varying vec2 vUv;
    float hash(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
    void main(){
      vec2 d=vUv-.5; vec2 av=vec2(uAspect,1.); float rad=length(d*av)/(.5*length(av));
      float edge=smoothstep(.3,1.,rad);
      float bl=uSpeed*.045*smoothstep(.2,1.,rad);
      float ca=(.0012+uSpeed*.0035)*edge;
      vec3 c=vec3(0.); float n=0.;
      for(int i=0;i<6;i++){ float t=float(i)/5.; if(i>0 && bl<.0008) break;
        float k=1.-bl*t;
        c.r+=texture2D(tDiffuse,.5+d*k*(1.+ca)).r; c.g+=texture2D(tDiffuse,.5+d*k).g; c.b+=texture2D(tDiffuse,.5+d*k*(1.-ca)).b; n+=1.; }
      c/=n;
      c=mix(c,c*c*(3.-2.*c),.16);
      float lum=dot(c,vec3(.2126,.7152,.0722));
      float sw=1.-smoothstep(0.,.55,lum), hw=smoothstep(.4,1.,lum);
      c+=vec3(-.0009,.0025,.004)*sw;
      c*=mix(vec3(1.),vec3(.92,1.0,1.07),sw*.7);
      c*=mix(vec3(1.),vec3(1.14,1.02,.84),hw*.6);
      c=max(c,0.); lum=dot(c,vec3(.2126,.7152,.0722));
      c=max(mix(vec3(lum),c,1.1*(1.-.4*smoothstep(.7,1.,lum))),0.);
      c*=1.-(.46+uSpeed*.12)*smoothstep(.22-uSpeed*.08,1.05,rad);
      c=mix(c,vec3(.75,.1,.08),uHit*smoothstep(.25,1.,rad)*.55);
      float g=hash(vUv*uRes+fract(uTime*.37)*977.)-.5;
      c+=g*.03*(1.15-.75*lum)*smoothstep(.015,.14,lum);
      gl_FragColor=vec4(c,1.);
    }`
});
composer.addPass(grade);
document.body.classList.add('post');
// iOS "silent black canvas" watchdog: if real pixels go black, drop to direct rendering
let wdT = 0, wdBlack = 0; const wdPx = new Uint8Array(4);
function watchdog(rdt) {
  if (!usePost && !(GFX && GFX.on)) return;
  wdT += rdt; if (wdT < .8) return; wdT = 0;
  const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight; let m = 0;
  for (const [x, y] of [[.5, .5], [.5, .82], [.25, .3], [.75, .3]]) { gl.readPixels((x * w) | 0, (y * h) | 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, wdPx); m = Math.max(m, wdPx[0], wdPx[1], wdPx[2]); }
  if (m <= 2) { if (++wdBlack >= 2 && GFX && GFX.on) { wdBlack = 1; GFX.black(); } else if (wdBlack >= 2) { usePost = false; document.body.classList.remove('post'); console.warn('[gfx] post-processing disabled: black output detected'); } }
  else wdBlack = 0;
}
function renderFrame(rdt = 0) { if (document.body.classList.contains('art-on') && !PICK && state === 'title') return; if (GFX && GFX.on) { if (GFX.render(rdt)) return; } if (usePost) composer.render(); else renderer.render(scene, camera); }

function updateScale() {
  const h = renderer.domElement.height;
  ptUniforms.uScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
}
function resize() {
  const w = innerWidth, h = innerHeight;
  if (GFX) { camera.aspect = w / h; camera.updateProjectionMatrix(); GFX.resize(w, h); updateScale(); return; }
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); updateScale();
  composer.setPixelRatio(DPR); composer.setSize(w, h);
  grade.uniforms.uRes.value.set(w * DPR, h * DPR); grade.uniforms.uAspect.value = w / h;
}
addEventListener('resize', resize); resize();

/* ================================================================
   Loop
================================================================ */
let last = performance.now(), perfAcc = 0, perfN = 0, perfT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const frameGap = now - last, cpu0 = performance.now();
  const rdt = Math.max(0, Math.min((now - last) / 1000, .05)); last = Math.max(last, now);
  // adaptive resolution
  perfAcc += rdt; perfN++; perfT += rdt;
  if (!GFX && perfT > 2.5) { const avg = perfAcc / perfN; if (avg > .024 && DPR > 1) { DPR = Math.max(1, DPR - .25); renderer.setPixelRatio(DPR); resize(); } perfAcc = perfN = perfT = 0; }
  if (state === 'paused') { if (GFX) GFX.frame(frameGap, false); renderFrame(0); return; }
  if (G.slowT > 0) G.slowT -= rdt;
  const ts = G.slowT > 0 ? G.slowV : 1;
  const dt = rdt * ts;
  G.T += dt; seaTime.value = G.T;
  if (GFX) GFX.frame(frameGap, state === 'play');
  if (state === 'play' && (keys.fire || keys.mouse || keys.btn)) P.hold = (P.hold || 0) + rdt;
  else { if (FEATURES.mega && P.hold >= .7 && state === 'play') throwMega(); P.hold = 0; }
  if (G.turboT > 0) { G.turboT -= dt; G.turbo = Math.max(0, G.turboT / G.turboDur); if (G.turboT <= 0) { G.turbo = 0; P.inv = 1.2; } }
  if (state === 'play') {
    const zNow = zoneW(P.z), zAhead = zoneW(P.z - 75);
    G.zm = zNow > .5 ? 2 : 1;
    if (zAhead > .15 && !G.zWarn) { G.zWarn = true; banner('Smalt og bratt!', 'Juvet · styr imot svingene · dobbel poeng'); buzz([15, 40, 15]); }
    if (zNow < .02 && zAhead < .02 && G.zWarn) { G.zWarn = false; if (G.zIn) { G.zIn = false; G.score += 400 * SAVE.lvl; pop('JUVET KLART! +' + 400 * SAVE.lvl, wpos(P.lat, P.z - 6, 3), 'gold'); } }
    if (zNow > .5) G.zIn = true;
    const ms = Math.floor(G.dist / 500);
    if (!FREE && ms > G.ms) { G.ms = ms; G.score += 200 * ms * SAVE.lvl; G.ammo = Math.min(G.ammoMax, G.ammo + 5); banner(`${ms * 500} m!`, `+${200 * ms * SAVE.lvl} poeng · +5 snøballer`); G.fwVolley = 5; fwT = 0; }
    const d50 = Math.floor(G.dist / 50); if (d50 > G.d50) { G.d50 = d50; track('dist', G.dist | 0, true); }
    if (GEN && !FREE) {
      // rows passed at the speed you really had: log any rule break
      while (G.rowPtr < GEN.rows.length && GEN.rows[G.rowPtr].d <= G.dist) {
        const r = GEN.rows[G.rowPtr++];
        if (P.rocketT > 0 || G.turboT > 0) G.boostEnd = G.runT;
        if (G.runT - (G.boostEnd ?? -99) < 5) { G.passed.length = 0; continue; }   // still faster than planned after a turbo or rocket
        G.passed.push({ d: r.d, cells: r.cells, v: P.speed, id: r.chunk.id }); if (G.passed.length > 6) G.passed.shift();
        const v = validateSequence(G.passed, P.speed).violations.filter(x => x.d === r.d);
        if (v.length) { G.ruleBreaks += v.length; console.warn('[regelbrudd]', r.chunk.id, v.map(x => x.rule).join(', '), Math.round(r.d) + ' m'); }
      }
      const ch = genChunkAt(GEN, G.dist);
      if (ch !== G.chunkNow) { G.chunkNow = ch;
        if (ch && ch.rolle === 'belønning') { const r = runners.find(r => r.active && r.state === 'ride'); if (r) say(o => wpos(r.lat, r.z, 2.6, o), 'Hehe!', 1.6, r); } }
    }
  }
  if (G.chainT > 0) { G.chainT -= dt; if (G.chainT <= 0) G.chain = 0; }
  if (state === 'play' && G.ammo < 10) { G.regen = (G.regen || 0) + dt; if (G.regen > 1.3) { G.regen = 0; G.ammo++; } }
  updatePlayer(dt);
  ensureChunks(false);
  updateFight(dt); updateSanta(dt); updateRunners(dt); updateChaser(dt); updateTraps(dt); updateFlames(dt); updateGroomers(dt); updateTraffic(dt); updateMWarn(); updateMachines(); updateTeams(dt); updatePads(dt); updateSP(dt); updateCrossers(dt); updateFireworks(dt); updatePins(dt); updatePickups(dt); updateCoins(dt); updateCrates(dt); updateSnowballs(dt); updateMegas(dt); updateDebris(dt);
  gameBotTick();
  if (state === 'play' && !fin) checkCollisions();
  updateGates();
  updateRace(dt);
  if (RACE && state === 'play') updateDraft(dt);
  updateTips(dt);
  updatePick(dt);
  fx.update(dt);
  updateCamera(dt, rdt);
  updateLights();
  if (GFX) sfxUpdate(dt, rdt);
  updatePops(rdt); updateBubbles(rdt); updateHp();
  snowU.uTime.value = G.T; snowU.uCam.value.copy(camera.position);
  { // headwind: flakes come at you faster the faster you go
    const play = state === 'play';
    snowU.uSpd.value = damp(snowU.uSpd.value, play ? clamp((P.speed - 14) / 24, 0, 1) * (G.turboT > 0 ? 1.35 : 1) : 0, 3, rdt);
    _rd.set(cx(P.z - 1) - cx(P.z), cy(P.z - 1) - cy(P.z), -1).normalize();
    const k = P.speed * dt * (play ? .85 : .25);
    const wrap = (v, b) => { v.x = ((v.x % b.x) + b.x) % b.x; v.y = ((v.y % b.y) + b.y) % b.y; v.z = ((v.z % b.z) + b.z) % b.z; };
    snowU.uRush.value.addScaledVector(_rd, -k); wrap(snowU.uRush.value, snowU.uBox.value);
    snowU.uRushN.value.addScaledVector(_rd, -k * 1.7); wrap(snowU.uRushN.value, _nearBox);
  }
  if (AU.ctx && AU.wind) {
    const t = AU.ctx.currentTime, s = P.speed;
    AU.wind.g.gain.setTargetAtTime(Math.min(.2, .03 + s * .005), t, .15); AU.wind.fl.frequency.setTargetAtTime(300 + s * 22, t, .2);
    AU.hiss.g.gain.setTargetAtTime(P.air ? 0 : Math.min(.07, s * .0025), t, .08);
  }
  if (state === 'play') hud();
  DBG.fps = DBG.fps * .92 + (rdt > 0 ? 1 / rdt : 60) * .08;
  if (state === 'play') {
    G.runT = (G.runT || 0) + rdt;
    // first 3 seconds of a run: under 50 fps on average -> switch to low quality (once, remembered)
    if (!GFX && DBG.quality !== 'low' && G.runT > .4 && DBG.probeT < 3) { DBG.probeT += rdt; DBG.probeN++; if (DBG.probeT >= 3 && DBG.probeN / DBG.probeT < 50) setQuality('low'); }
  }
  updateDbg();
  if (GFX) GFX.cpuMs = (GFX.cpuMs || 4) * .9 + (performance.now() - cpu0) * .1;
  renderFrame(rdt);
  watchdog(rdt);
}
/* ---- SnowFX: start the graphics engine (read-only towards the game: it never touches physics, spawns or the random stream) ---- */
const sfxLegacy = { cone: coneMat.uniforms.uCol.value.clone(), pool: poolMat.opacity, glow: lampGlowMat.opacity, core: lampCoreMat.color.clone(), glowC: lampGlowMat.color.clone(), win: 1, spl: 1 };
function sfxBackdrop() { const on = GFX && GFX.on; skyline.visible = !(LV.theme || (on && LV.id !== 'park')); }   // the themed courses never show the park's city   // Tirol and Lofoten get SnowFX's own distant ridges
const sfxG = { P, G, get state() { return state; }, get rivals() { return PICK ? chooser3d.riders : RC.rivals; }, get picking() { return PICK; }, runners, teams, groomers, chunks, chaser, wpos, laneU, cx, gY, splash: false, splashKid: null, speedK: 0, hit: 0, slope: 0, groundY: (sp, z) => sp ? SPL.c.y : gY(0, z),
  nearTree() { const i = Math.floor(-P.z / CH) + 1, c = chunkMap.get(i); if (!c || !c.trees.length) return null; const t = c.trees[(Math.random() * c.trees.length) | 0]; if (t.k !== 'big' && t.k !== 'mid') return null; const e = t.m.elements; if (Math.abs(e[12] - cx(e[14])) > 17) return null; return { x: e[12], y: e[13], z: e[14] }; } };
function sfxUpdate(dt, rdt) {
  sfxG.splash = onSplashNow; sfxG.speedK = grade.uniforms.uSpeed.value; sfxG.hit = grade.uniforms.uHit.value; sfxG.slope = PP.s;
  if (onSplashNow) sfxG.splashKid = _v3kid.set(SPL.c.x + .55, SPL.c.y + 1.35, SPL.c.z + 2.5);
  GFX.update(dt, rdt, sfxG);
  if (GFX.on) {
    if (KIDM.pivot) { KIDM.pivot.rotation.z = GFX.lean; KIDM.pivot.position.y += GFX.land * .12; }
    pInner.position.x = (P.air || state === 'title') ? 0 : Math.sin(G.T * 67) * .006 * clamp((P.speed - 18) / 20, 0, 1);
    pBlob.material.opacity = .16; player.updateMatrixWorld(true);
    GFX.world.updateScarf(rdt, pInner, player.visible && state !== 'title' && !!KIDM.pivot && !HERO.on, P.speed, GFX.sky.wind, G.T, P.loop ? -1e6 : player.position.y - P.h);
  }
}
const _v3kid = new THREE.Vector3();
if (window.SNOWFX && window.SNOWFX.create && !URLP.headless) try {
  GFX = window.SNOWFX.create({ THREE, renderer, scene, camera, SMAAPass, isTouch, isIOS: IS_IOS, moon, MOON_OFF, lampLights, snowU, ptUniforms, sky, FOG, cityGlow, mtns, glowTex, canvasTex, wpos, gY, cx, cy, halfW, spH, NCH, CH, merge, paint, P_, vcMat, override: URLP.gfx, baseH: terrH,
    salt: () => runSalt, lv: () => LV.id, state: () => state, toast, textures: () => [snowTex, knitTex, padTex, skylineTex, ...[...treeMats.values()].map(m => m.map), SLED.mesh && SLED.mesh.material.map, BRIDGE.mat && BRIDGE.mat.map, KIDM.pivot && KIDM.pivot.children[0].material.map],
    snowCount: k => snowGeo.setDrawRange(0, Math.floor(SNOWN * k)),
    onResize: (pr, w, h) => { DPR = pr; if (GFX && GFX.on) composer.setSize(1, 1); else { composer.setPixelRatio(pr); composer.setSize(w, h); grade.uniforms.uRes.value.set(w * pr, h * pr); grade.uniforms.uAspect.value = w / h; } },
    onMode: (on, s, ch) => {
      for (const m of [lampGlowMat, lampCoreMat, flameMat, flameCoreMat, poolMat, fairyMat, spLightMat, headMat, beamMat, lanternMat, teamBeamMat, plowGlowMat, cabMat, beaconMat, starMat, glintMat]) if (m.fog === on) { m.fog = !on; m.needsUpdate = true; }   // additive light must fade out with distance, not turn into fog
      trailMat.visible = !(on && s.deform && s.snow); fxWinMat.visible = on;
      coneMat.uniforms.uCol.value.copy(sfxLegacy.cone).multiplyScalar(on ? (s.vol ? .16 : .55) : 1); poolMat.opacity = on ? .16 : sfxLegacy.pool; lampGlowMat.opacity = on ? .34 : sfxLegacy.glow; blobMat.opacity = on ? .16 : .26;
      bloom.enabled = on || s.bloom > 0; grade.enabled = on || s.grade > 0; document.body.classList.toggle('post', usePost); if (!on) { snowGeo.setDrawRange(0, Math.floor(SNOW_BASE * Math.min(1, s.part))); pInner.position.x = 0; }
      if (ch === null || ch.has('preset') || ch.has('terr')) for (const c of chunks) if (c.index > -99999) c.buildTerrain();
      sfxBackdrop(); camera.far = on ? 2400 : 1700; camera.updateProjectionMatrix();
    },
  });
  window.__gfx = GFX;   // debug: __gfx.sky.L / .cur for live sky tuning
  GFX.sideWindows = (houses, index) => { const L = []; let h = 0; for (const o of houses) { if (o.kind === 'church' || o.kind === 'arch') continue; const park = o.kind === 'house'; for (const sd of [-1, 1]) for (const [a, y] of park ? [[-1.4, 2.8], [1.2, 2.8], [-1.4, 5.6], [1.2, 5.6], [-1.4, 8.2], [1.2, 8.2]] : [[-1.2, 1.4], [1.2, 1.4], [0, 3.9]]) { h++; const q = hash(index * 3.7 + h, h * 1.9), c = WIN_LIT[(q * 97 | 0) % WIN_LIT.length], lit = q < .34, k = .42 + hash(h, index) * .3; L.push(paintRGB(new THREE.PlaneGeometry(.95, park ? 1.5 : 1.05).rotateY(sd * Math.PI / 2).translate(sd * (park ? 3.215 : 3.815), y, a), lit ? c[0] * k : .05, lit ? c[1] * k : .07, lit ? c[2] * k : .14).applyMatrix4(o.m)); } } if (!L.length) return null; const g = merge(L); L.forEach(x => x.dispose()); return g; };
  GFX.patchRig = m => { const old = m.onBeforeCompile; GFX.patch(m, old, sh => { old.call(m, sh); GFX.world.compileCloth(sh, { s1: '2.0', s2: '8.0', fuzz: '.5', weave: '.6', snow: '.3' }); }); };
  GFX.patchAll({ snow: snowMat, chunk: chunkMat, house: houseMat, vc: vcMat, knit: knitMat, ice: iceMat, creek: creekIceMat, loop: loopMat, coin: coinMesh.material });
  if (URLP.mood) GFX.sky.forced = URLP.mood;
} catch (e) { console.error('[SnowFX] kunne ikke starte', e); GFX = null; }
await Promise.all([loadTrees(), loadSled()]);
await loadProps();
buildSplash();
if (GFX) { GFX.world.setFar(TREES.kinds.mid); GFX.apply(null); } else fxWinMat.visible = false;
switchLevel(store.get('sj_level', 'park') === 'tirol' ? 'tirol' : 'park');
ShopSnow.start();
renderMeta();
if (DBG.quality === 'low' && !GFX) setQuality('low', true);
resetWorld(false);
renderer.compile(scene, camera);
window.__lab = { LB, get freeFar() { return freeFar; }, SPL, setSplashVariant, heroParts, SplashSong, P, G, ensureChunks, resetMountains, tfFree, nearHeng, tsGroomZone, TS_JUMPS, tsNearBridge, halfW, traffic, tfPlan: () => tfPlan, tsDepth, TS_PLOWS, get fin() { return fin; }, TS_COURSE, tsHeading, tsWall, tsPlace, BEND, heightAt: d => cy(-d), player, heroParts, THREE, rigs, oncoming, ONCOMING, groomers, FINISH, santa, SANTA, FL_GATE, loadBergen, get BERG() { return BERG; }, FL_VIEW, get flFar() { return flFar; }, FL_COURSE, FL_JUMPS, KOLLEN, fight, SNOWFIGHT, throwBall, get snowballs() { return snowballs; }, get pickups() { return pickups; }, get coins() { return coins; }, PICK_SEATS, PICK_CAM, placeOnPath, wpos, freeLine, halfW, cxOf: cx, startTheme, LOFOTEN_COURSE, HOPP_COURSE, HOPP_JUMPS, RC, HERO, pickHero, openChooser, closeChooser, chooser3d, get PICK() { return PICK; }, keys, fireBoost, startDay, chunkList: () => chunks, get CFG() { return CFG; }, get RACE_LEN() { return RACE_LEN; }, freeBumps, get GFX() { return GFX; }, renderer, scene, laneTo, spSlotG, SPX, get SP() { return SP; }, get pads() { return pads; }, simRun, botThink, newGen, genGet, PHYS, obstacleHits, groomerHits, lanesCovered, laneU, laneW, newBot, LEVELS, setLv: id => { LV = LEVELS[id]; PP = LV.path; },
  get runners() { return runners; }, get pins() { return pins; }, get P() { return P; }, get G() { return G; }, get debris() { return debris; }, get camera() { return camera; }, get pickups() { return pickups; }, get coins() { return coins; }, koRunner, bowlPin,
  // debug: step the game by hand when the tab is hidden (no rAF)
  step(n = 60) { let t = last; const raf = window.requestAnimationFrame; window.requestAnimationFrame = cb => cb === frame ? 0 : raf.call(window, cb);   // frame() asks for the next frame itself: without this every step starts one more endless loop
    try { for (let i = 0; i < n; i++) { if (state === 'paused') state = 'play'; t += 1000 / 60; frame(t); } } finally { window.requestAnimationFrame = raf; }
    return { state, dist: G.dist | 0, danger: +G.danger.toFixed(1), stumbles: G.stumbles, rocket: +P.rocketT.toFixed(1), mag: +P.magT.toFixed(1), h: +P.h.toFixed(1), lane: P.lane }; }, startPower, crashPlayer, get chaser() { return chaser; }, get player() { return player; }, get machines() { return machines; }, get teams() { return teams; } };
if (URLP.headless) { ShopSnow.stop(); runHeadless(); }
else {
  loadAllPacks();   // background fetch of every moved model pack while the title screen is up; startGame() waits for all of them
  requestAnimationFrame(t => { last = t; frame(t); const ld = $('loading'); ld.style.opacity = 0; setTimeout(() => ld.remove(), 700); });
  if (GBOT || URLP.seed != null || URLP.at != null) setTimeout(() => startGame(false), 400);
}
