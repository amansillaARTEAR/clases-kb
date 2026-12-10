// Robot de Instagram (Niten Dojo · Renshu Team)
// - preparar: algunos días al azar arma un post (de una clase reciente o de un tema de posts/temas.json)
//   y lo deja "pendiente" en Firestore (colección igpost) para que Ale lo apruebe desde la app.
// - publicar: sube a Instagram los posts aprobados, con la API oficial (sin contraseña).
// Uso: node posts/robot.mjs todo | preparar | publicar   ·   node posts/robot.mjs prueba (sin Firebase ni Instagram)
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGES = 'https://amansillaartear.github.io/clases-kb/';
const API = 'https://graph.instagram.com/v23.0';
const POR_SEMANA = +(process.env.POSTS_POR_SEMANA || 3);
const FORZAR = process.env.FORZAR === 'true';
const MODO = process.argv[2] || 'todo';
const log = (...a) => console.log('•', ...a);
const temas = () => JSON.parse(fs.readFileSync(path.join(RAIZ, 'posts/temas.json'), 'utf8'));
// la app guarda las listas dentro de listas envueltas en { __a: [...] }
const dec = v => Array.isArray(v) ? v.map(dec) : (v && typeof v === 'object') ? (Object.keys(v).length === 1 && '__a' in v ? dec(v.__a) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]))) : v;
const hoyAR = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);

// arma placas y texto con el mismo código de la app (claude/index.html), en un navegador sin pantalla
async function render(tipo, data, banco) {
  let pw; try { pw = await import('playwright'); } catch (e) { throw new Error('Falta instalar playwright (npm install --prefix posts)'); }
  try { execSync('npx --prefix posts playwright install chromium', { cwd: RAIZ, stdio: 'ignore' }); } catch (e) {}
  const b = await pw.chromium.launch();
  try {
    const p = await b.newPage();
    await p.goto('file://' + path.join(RAIZ, 'claude/index.html'));
    await p.waitForFunction(() => typeof window.igRender === 'function' && typeof S !== 'undefined' && S.loaded?.banco, null, { timeout: 30000 });
    return await p.evaluate(async ([tipo, data, banco]) => {
      if (banco) { S._bm = banco.bm.items || []; S._borr = banco.bm.borrados || []; S._bx = banco.bx; S._aj = banco.aj; S._ex = banco.ex; combinarBanco(); }
      return await window.igRender(tipo, data);
    }, [tipo, data, banco]);
  } finally { await b.close(); }
}

function guardarImgs(id, imgs) {
  const L = imgs.length > 10 ? [...imgs.slice(0, 9), imgs[imgs.length - 1]] : imgs; // Instagram acepta hasta 10 por carrusel
  return L.map((u, i) => { const f = `posts/img/${id}-${i + 1}.jpg`; fs.writeFileSync(path.join(RAIZ, f), Buffer.from(u.split(',')[1], 'base64')); return f; });
}

async function firebase() {
  const { default: admin } = await import('firebase-admin');
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SA)) });
  return admin.firestore();
}

async function preparar(db) {
  const col = db.collection('igpost');
  const recientes = (await col.orderBy('creado', 'desc').limit(80).get()).docs.map(d => ({ id: d.id, ...d.data() }));
  if (recientes.some(x => x.estado === 'pendiente')) { log('Hay un post esperando aprobación: no preparo otro.'); return; }
  if (!FORZAR && recientes.some(x => (x.creado || '').slice(0, 10) === hoyAR())) { log('Hoy ya preparé un post.'); return; }
  if (!FORZAR && Math.random() > POR_SEMANA / 7) { log('Hoy no toca post (es al azar).'); return; }
  // clase reciente que todavía no se usó
  const usadas = new Set(recientes.map(x => x.claseId).filter(Boolean));
  const clases = (await db.collection('clases').orderBy('fecha', 'desc').limit(6).get()).docs.map(d => ({ ...dec(d.data()), _id: d.id }));
  const cl = clases.find(c => !usadas.has(c._id) && !c.soloAsistencia && !c.difer && Date.now() - new Date(c.fecha) < 4 * 864e5 && (c.bloques || []).some(b => (b.items || []).length));
  let tipo, data, extra, banco = null;
  if (cl && Math.random() < .5) {
    tipo = 'clase'; data = cl; extra = { claseId: cl._id, titulo: 'Clase del ' + new Date(cl.fecha).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: 'America/Argentina/Buenos_Aires' }) };
    const g = async p => { const s = await db.doc(p).get(); return s.exists ? dec(s.data()) : null; };
    banco = { bm: (await g('banco/ejercicios')) || {}, bx: ((await g('banco/extra')) || {}).items || [], aj: (await g('banco/ajustes')) || { items: [], borrados: [] }, ex: (await db.collection('extras').get()).docs.map(d => dec(d.data())) };
  } else {
    const T = temas(), usados = new Set(recientes.map(x => x.tema).filter(x => x != null));
    let libres = T.map((_, i) => i).filter(i => !usados.has(i)); if (!libres.length) libres = T.map((_, i) => i);
    // no repetir la categoría del último tema
    const ult = recientes.find(x => x.tipo === 'tema')?.cat; const otra = libres.filter(i => T[i].cat !== ult); if (otra.length) libres = otra;
    const i = libres[Math.floor(Math.random() * libres.length)];
    tipo = 'tema'; data = T[i]; extra = { tema: i, titulo: T[i].t, cat: T[i].cat };
  }
  log('Preparo un post de', tipo === 'tema' ? `tema: ${data.t}` : extra.titulo);
  const r = await render(tipo, data, banco);
  const id = col.doc().id, files = guardarImgs(id, r.imgs);
  execSync(`git add ${files.join(' ')} && git commit -q -m "Robot Instagram: placas ${id}" && git push -q`, { cwd: RAIZ, stdio: 'inherit' });
  await col.doc(id).set({ tipo, ...extra, texto: r.texto, imgs: files.map(f => PAGES + f), estado: 'pendiente', creado: new Date().toISOString() });
  log('Listo: quedó para aprobar en la app (Historial).');
}

async function tokenIG(db) {
  const ref = db.doc('privado/instagram'); const s = await ref.get(); let t = s.exists ? s.data() : {};
  if (process.env.IG_TOKEN && t.semilla !== process.env.IG_TOKEN.slice(-12)) t = { token: process.env.IG_TOKEN, semilla: process.env.IG_TOKEN.slice(-12), renovado: '2000-01-01' };
  if (!t.token) return null;
  if (Date.now() - new Date(t.renovado) > 7 * 864e5) { // la clave dura 60 días: se renueva sola cada semana
    const r = await (await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(t.token)}`)).json().catch(() => ({}));
    if (r.access_token) { t = { ...t, token: r.access_token, renovado: new Date().toISOString() }; await ref.set(t); log('Clave de Instagram renovada.'); }
    else if (!s.exists) await ref.set(t);
  }
  return t.token;
}

async function ig(token, ruta, params, metodo = 'POST') {
  const u = new URL(API + ruta); let r;
  if (metodo === 'GET') { Object.entries({ ...params, access_token: token }).forEach(([k, v]) => u.searchParams.set(k, v)); r = await fetch(u); }
  else r = await fetch(u, { method: 'POST', body: new URLSearchParams({ ...params, access_token: token }) });
  const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error(j.error?.message || `Instagram respondió ${r.status}`); return j;
}
const esperar = ms => new Promise(r => setTimeout(r, ms));
async function listo(token, id) { for (let k = 0; k < 20; k++) { const s = await ig(token, '/' + id, { fields: 'status_code' }, 'GET'); if (s.status_code === 'FINISHED') return; if (s.status_code === 'ERROR') throw new Error('Instagram no pudo procesar una imagen'); await esperar(3000); } throw new Error('Instagram tardó demasiado en procesar las imágenes'); }

async function publicarIG(token, imgs, texto) {
  const yo = await ig(token, '/me', { fields: 'user_id,username' }, 'GET'), uid = yo.user_id || yo.id;
  const hijos = []; for (const u of imgs) { const h = await ig(token, `/${uid}/media`, { image_url: u, is_carousel_item: 'true' }); await listo(token, h.id); hijos.push(h.id); }
  const c = await ig(token, `/${uid}/media`, { media_type: 'CAROUSEL', children: hijos.join(','), caption: texto }); await listo(token, c.id);
  return (await ig(token, `/${uid}/media_publish`, { creation_id: c.id })).id;
}

async function publicar(db) {
  const ap = (await db.collection('igpost').where('estado', '==', 'aprobado').get()).docs; if (!ap.length) { log('No hay posts aprobados para publicar.'); return; }
  const token = await tokenIG(db);
  if (!token) { log('Instagram todavía no está conectado (falta el secreto IG_TOKEN).'); for (const d of ap) await d.ref.update({ aviso: 'Instagram todavía no está conectado: por ahora usá "Lo subo yo".' }); return; }
  for (const d of ap) { const p = d.data();
    const ok = await Promise.all((p.imgs || []).map(u => fetch(u, { method: 'HEAD' }).then(r => r.ok, () => false)));
    if (!ok.every(Boolean)) { log('Las imágenes todavía no están publicadas en GitHub Pages: pruebo en la próxima vuelta.'); continue; }
    try { const id = await publicarIG(token, p.imgs, p.texto); await d.ref.update({ estado: 'publicado', publicado: new Date().toISOString(), igId: id, aviso: null }); log('Publicado en Instagram:', p.titulo); }
    catch (e) { await d.ref.update({ estado: 'error', error: String(e.message || e).slice(0, 300) }); log('Error al publicar:', e.message); }
  }
}

if (MODO === 'prueba') { // arma un post de tema y lo guarda en /tmp, sin tocar nada
  const ids = process.argv.slice(3).map(Number); if (!ids.length) ids.push(0);
  for (const t of ids) { const r = await render('tema', temas()[t]); r.imgs.forEach((u, i) => fs.writeFileSync(`/tmp/prueba-${t}-${i + 1}.jpg`, Buffer.from(u.split(',')[1], 'base64'))); console.log(r.texto, '\n'); }
} else {
  if (!process.env.FIREBASE_SA) { log('Falta el secreto FIREBASE_SA: el robot todavía no está configurado.'); process.exit(0); }
  const db = await firebase();
  if (MODO === 'todo' || MODO === 'publicar') await publicar(db);
  if (MODO === 'todo' || MODO === 'preparar') await preparar(db);
}
