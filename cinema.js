'use strict';

const motion = matchMedia('(prefers-reduced-motion: reduce)');
const phone = matchMedia('(max-width: 740px)');
const main = document.querySelector('main');
const header = document.querySelector('.header');
const links = [...document.querySelectorAll('nav a')];
const bar = document.querySelector('.story-progress');
const chapters = [...document.querySelectorAll('[data-scene]')].map(section => ({
  section,
  id: section.dataset.scene,
  copy: section.querySelector('.copy'),
  stage: section.querySelector('.stage'),
  alternate: section.classList.contains('alternate')
}));

const profiles = {
  wide: {directory:'wide', width:512, height:288, columns:3, tileSize:6, frames:96, cacheLimit:8},
  phone: {directory:'compact', width:216, height:288, columns:4, tileSize:8, frames:80, cacheLimit:5}
};
const crossfadePortion = 0.28;
const clamp = value => Math.max(0, Math.min(value, 1));
const cache = new Map();
const pending = new Map();
const failedUntil = new Map();
let profile = phone.matches ? profiles.phone : profiles.wide;
let previousScroll = null;
let direction = 1;
let lastPaint = '';

const footer = document.querySelector('footer');
const journey = document.createElement('div');
journey.className = 'journey';
const track = document.createElement('div');
track.className = 'chapter-track';
const cinema = document.createElement('div');
cinema.className = 'cinema';
cinema.innerHTML = '<div class="stage"><div class="screen"><div class="film" aria-hidden="true"><div class="film-layer"></div><div class="film-layer"></div></div></div><input class="timeline" type="range" min="0" max="1000" value="0" aria-label="Scene timeline"></div>';
const stage = cinema.querySelector('.stage');
const screen = cinema.querySelector('.screen');
const film = cinema.querySelector('.film');
const layers = [...film.children];
const timeline = cinema.querySelector('.timeline');
let layout = null;
const lastTile = () => Math.ceil(profile.frames / profile.tileSize) - 1;
let active = -1;
let scheduled = false;
let enhanced = false;

function queueSync() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(sync);
}

function tilePath(chapter, tile) {
  if (!chapter || tile < 0 || tile > lastTile()) return null;
  const number = String(tile + 1).padStart(2, '0');
  return 'sequence/' + profile.directory + '/' + chapter.id + '-' + number + '.webp';
}

async function decode(blob) {
  const image = new Image();
  const objectUrl = URL.createObjectURL(blob);
  try {
    image.src = objectUrl;
    if (typeof image.decode === 'function') await image.decode();
    else if (!image.complete) await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
    });
    return image;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function loadTile(path, highPriority) {
  const request = new AbortController();
  pending.set(path, request);
  try {
    const response = await fetch(path, {signal:request.signal, priority:highPriority ? 'high' : 'low'});
    if (!response.ok) throw new Error('Frame request failed');
    const image = await decode(await response.blob());
    if (request.signal.aborted) {
      image.close?.();
      return;
    }
    cache.set(path, image);
    while (cache.size > profile.cacheLimit) {
      const oldest = cache.keys().next().value;
      cache.get(oldest).close?.();
      cache.delete(oldest);
    }
  } catch {
    if (!request.signal.aborted) failedUntil.set(path, performance.now() + 5000);
  } finally {
    if (pending.get(path) === request) pending.delete(path);
    queueSync();
  }
}

function scheduleTiles(paths) {
  const desired = [...new Set(paths.filter(Boolean))];
  for (const [path, request] of pending) {
    if (desired.includes(path)) continue;
    request.abort();
    pending.delete(path);
  }
  for (const [index, path] of desired.entries()) {
    if (pending.size >= 2) break;
    if (cache.has(path) || pending.has(path) || (failedUntil.get(path) || 0) > performance.now()) continue;
    void loadTile(path, index === 0);
  }
}

function frameAt(chapter, index) {
  const path = tilePath(chapter, Math.floor(index / profile.tileSize));
  const image = cache.get(path);
  if (!image) return null;
  cache.delete(path);
  cache.set(path, image);
  const frame = index % profile.tileSize;
  return {
    image, path, index,
    width:profile.width, height:profile.height, columns:profile.columns,
    column:frame % profile.columns, row:Math.floor(frame / profile.columns)
  };
}

function overviewPath(chapter) {
  return chapter ? 'sequence/' + profile.directory + '/' + chapter.id + '-overview.webp' : null;
}

function overviewAt(chapter, progress) {
  const path = overviewPath(chapter);
  const image = cache.get(path);
  if (!image) return null;
  cache.delete(path);
  cache.set(path, image);
  const index = Math.round(progress * 11);
  return {image, path, index, width:profile.width * (phone.matches ? 2 / 3 : 1 / 2),
    height:profile.height * (phone.matches ? 2 / 3 : 1 / 2), columns:4, column:index % 4, row:Math.floor(index / 4)};
}

function paintLayer(layer, frame, opacity, w, h) {
  if (!frame) {
    layer.hidden = true;
    layer.replaceChildren();
    return;
  }
  layer.hidden = false;
  layer.style.opacity = String(opacity);
  if (layer.firstChild !== frame.image) layer.replaceChildren(frame.image);
  const scale = Math.max(w / frame.width, h / frame.height);
  const x = (w - frame.width * scale) / 2 - frame.column * frame.width * scale;
  const y = (h - frame.height * scale) / 2 - frame.row * frame.height * scale;
  const width = frame.columns * frame.width * scale + 'px';
  if (frame.image.style.width !== width) frame.image.style.width = width;
  frame.image.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
}

function clearTiles() {
  for (const request of pending.values()) request.abort();
  pending.clear();
  for (const image of cache.values()) image.close?.();
  cache.clear();
  failedUntil.clear();
  lastPaint = '';
}

function readLayout() {
  const viewport = enhanced ? main : document.documentElement;
  return {
    stops:chapters.map(chapter => enhanced ? chapter.section.offsetTop : chapter.section.getBoundingClientRect().top + viewport.scrollTop),
    lengths:chapters.map(chapter => chapter.section.offsetHeight),
    total:Math.max(0,viewport.scrollHeight - viewport.clientHeight),
    stageHeight:cinema.offsetHeight,
    width:screen.clientWidth,
    height:screen.clientHeight
  };
}

function sync() {
  scheduled = false;
  const metrics = layout ?? (layout = readLayout());
  const scroll = enhanced ? main.scrollTop : document.documentElement.scrollTop;
  if (previousScroll !== null && scroll !== previousScroll) direction = Math.sign(scroll - previousScroll);
  previousScroll = scroll;
  const travelled = clamp(scroll / Math.max(1,metrics.total));
  bar.style.transform = 'scaleX(' + travelled + ')';
  if (enhanced && document.activeElement !== timeline) timeline.value = String(Math.round(travelled * 1000));
  let index = 0;
  for (let i = 1; i < chapters.length && metrics.stops[i] <= scroll + 1; i++) index = i;
  const chapter = chapters[index];
  if (index !== active) {
    for (const link of links) {
      if (link.hash === '#' + chapter.id) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    if (enhanced) {
      const oldCopy = chapters[active]?.copy;
      if (!oldCopy?.contains(document.activeElement) && oldCopy) oldCopy.hidden = true;
      chapter.copy.hidden = false;
      stage.classList.toggle('alternate', chapter.alternate);
      stage.style.justifyContent = chapter.alternate ? 'flex-end' : '';
      const suffix = phone.matches ? '-phone' : '';
      screen.style.backgroundImage = "url('assets/" + chapter.id + suffix + ".webp')";
      film.style.visibility = 'hidden';
      lastPaint = '';
    }
    active = index;
  }
  if (!enhanced) return;
  const fullLength = metrics.lengths[index];
  const span = index === chapters.length - 1 ? Math.max(1, fullLength - metrics.stageHeight) : fullLength;
  const progress = clamp((scroll - metrics.stops[index]) / span);
  const frameIndex = Math.round(progress * (profile.frames - 1));
  const tile = Math.floor(frameIndex / profile.tileSize);
  const incoming = index > 0 && progress < crossfadePortion;
  const previousChapter = chapters[index - 1];
  const nextChapter = chapters[index + 1];
  const target = tilePath(chapter, tile);
  const seam = incoming ? tilePath(previousChapter, lastTile()) : null;
  const adjacent = direction > 0 ? nextChapter : previousChapter;
  const adjacentTile = direction > 0 ? 0 : lastTile();
  const nearEdge = direction > 0 ? progress > 0.72 : progress < 0.24;
  const frame = frameAt(chapter, frameIndex) ?? overviewAt(chapter, progress);
  const previous = incoming ? (frameAt(previousChapter, profile.frames - 1) ?? overviewAt(previousChapter, 1)) : null;
  scheduleTiles([
    overviewPath(chapter),
    target,
    seam,
    tilePath(chapter, tile + direction),
    nearEdge ? overviewPath(adjacent) : null,
    nearEdge ? tilePath(adjacent, adjacentTile) : null,
    tilePath(chapter, tile - direction)
  ]);
  if (!frame && !previous) return;
  const w = metrics.width;
  const h = metrics.height;
  if (!w || !h) return;
  const blend = previous ? clamp(progress / crossfadePortion) : 1;
  const paint = [frame?.path, frame?.index, previous?.path, Math.round(blend * 100), w, h].join('|');
  if (paint === lastPaint) return;
  lastPaint = paint;
  const opacity = blend * blend * (3 - 2 * blend);
  paintLayer(layers[0], previous, 1, w, h);
  paintLayer(layers[1], frame, opacity, w, h);
  film.style.visibility = 'visible';
}

function refreshLayout() {
  layout = null;
  queueSync();
}

function jumpTo(hash, updateUrl = false) {
  if (!enhanced) return;
  const index = chapters.findIndex(chapter => '#' + chapter.id === hash);
  if (index < 0) return;
  const metrics = layout ?? (layout = readLayout());
  main.scrollTop = metrics.stops[index];
  if (updateUrl && location.hash !== hash) history.pushState(null, '', hash);
  queueSync();
}

function adaptMotion() {
  const enable = !motion.matches;
  if (enable === enhanced) return;
  enhanced = enable;
  active = -1;
  layout = null;
  main.classList.toggle('cinematic', enable);
  document.body.classList.toggle('scroll-experience', enable);
  if (enable) {
    film.style.visibility = 'hidden';
    main.tabIndex = 0;
    main.setAttribute('aria-label','BerryBurst scroll experience');
    journey.replaceChildren(cinema, track);
    main.append(journey, footer);
    for (const chapter of chapters) {
      track.append(chapter.section);
      chapter.copy.hidden = true;
      stage.append(chapter.copy);
    }
    if (location.hash) jumpTo(location.hash);
  } else {
    clearTiles();
    main.removeAttribute('tabindex');
    main.removeAttribute('aria-label');
    for (const chapter of chapters) {
      main.append(chapter.section);
      chapter.copy.hidden = false;
      chapter.stage.append(chapter.copy);
    }
    journey.remove();
    main.after(footer);
  }
  refreshLayout();
}

stage.addEventListener('focusout', () => {
  requestAnimationFrame(() => {
    chapters.forEach((chapter, index) => {
      if (index !== active && !chapter.copy.contains(document.activeElement)) chapter.copy.hidden = true;
    });
  });
});

main.addEventListener('scroll', queueSync, {passive:true});
for (const type of ['scroll', 'pageshow']) window.addEventListener(type, queueSync, {passive:true});
window.addEventListener('resize', refreshLayout);
window.addEventListener('hashchange', () => jumpTo(location.hash));
window.addEventListener('popstate', () => jumpTo(location.hash || '#home'));
main.addEventListener('keydown', event => {
  if (!enhanced || event.target !== main) return;
  const distances = {ArrowDown:80, ArrowUp:-80, PageDown:main.clientHeight, PageUp:-main.clientHeight, Home:-main.scrollTop, End:main.scrollHeight};
  if (!(event.key in distances)) return;
  event.preventDefault();
  main.scrollTop += distances[event.key];
});
document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="#"]');
  if (!link || !enhanced || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  jumpTo(link.hash, true);
});
timeline.addEventListener('input', () => {
  const metrics = layout ?? (layout = readLayout());
  main.scrollTop = metrics.total * Number(timeline.value) / 1000;
});
motion.addEventListener('change', adaptMotion);
phone.addEventListener('change', () => {
  clearTiles();
  profile = phone.matches ? profiles.phone : profiles.wide;
  for (const layer of layers) layer.replaceChildren();
  film.style.visibility = 'hidden';
  if (enhanced) for (const chapter of chapters) chapter.copy.hidden = !chapter.copy.contains(document.activeElement);
  active = -1;
  refreshLayout();
});
if ('ResizeObserver' in window) {
  const measure = new ResizeObserver(refreshLayout);
  measure.observe(header);
  measure.observe(track);
  measure.observe(screen);
}
adaptMotion();
queueSync();

const detail = document.querySelector('#details');
const title = document.querySelector('#detail-title');
const body = document.querySelector('#detail-body');
for (const trigger of document.querySelectorAll('[data-dialog]')) {
  trigger.addEventListener('click', () => {
    const template = document.getElementById(trigger.dataset.dialog);
    title.textContent = trigger.textContent;
    body.replaceChildren(template.content.cloneNode(true));
    detail.showModal();
  });
}
detail.addEventListener('submit', event => {
  if (event.target.id !== 'contact-form') return;
  event.preventDefault();
  const form = new FormData(event.target);
  event.target.querySelector('[role="status"]').textContent = 'Message preview for ' + form.get('name').trim() + '. Your message has not been sent.';
});
