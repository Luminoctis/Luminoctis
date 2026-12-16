const { getCards, getPositions, savePositions, subscribe } =
  ChromeUtils.importESModule(new URL("./completed.mjs", import.meta.url).href);

const STEP = 1 / 120;
const EDGE = 8;
const TAU = 2 * Math.PI;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const dot = (ax, ay, bx, by) => ax * bx + ay * by;
const cross = (ax, ay, bx, by) => ax * by - ay * bx;

function orient(body, angle) {
  body.angle = angle % TAU;
  const c = Math.cos(body.angle);
  const s = Math.sin(body.angle);
  body.axes = [[c, s], [-s, c]];
  body.ex = Math.abs(c) * body.hw + Math.abs(s) * body.hh;
  body.ey = Math.abs(s) * body.hw + Math.abs(c) * body.hh;
}

function extent(body, nx, ny) {
  const [[c, s]] = body.axes;
  return Math.abs(dot(c, s, nx, ny)) * body.hw + Math.abs(cross(c, s, nx, ny)) * body.hh;
}

function bounds(body, room) {
  const left = Math.min(room.width / 2, EDGE + body.ex);
  const top = Math.min(room.height / 2, EDGE + body.ey);
  return { left, top, right: room.width - left, bottom: room.height - top };
}

function keepInside(body, room) {
  const { left, top, right, bottom } = bounds(body, room);
  body.x = clamp(body.x, left, right);
  body.y = clamp(body.y, top, bottom);
}

function pack(body, room) {
  const { left, top, right, bottom } = bounds(body, room);
  return {
    x: right === left ? .5 : clamp((body.x - left) / (right - left), 0, 1),
    y: bottom === top ? .5 : clamp((body.y - top) / (bottom - top), 0, 1),
    angle: body.angle,
  };
}

function unpack(body, room, saved) {
  orient(body, saved.angle);
  const { left, top, right, bottom } = bounds(body, room);
  body.x = left + clamp(saved.x, 0, 1) * (right - left);
  body.y = top + clamp(saved.y, 0, 1) * (bottom - top);
}

function stopBody(body) {
  body.vx = body.vy = body.spin = 0;
}

// Pick the face pointing most directly along the normal. Its endpoints are used
// to find a contact between a corner and an edge, or near the middle of two faces.
function face(body, nx, ny) {
  const [u, v] = body.axes;
  const alongU = dot(...u, nx, ny);
  const alongV = dot(...v, nx, ny);
  const first = Math.abs(alongU) >= Math.abs(alongV);
  const [ax, ay] = first ? u : v;
  const [tx, ty] = first ? v : u;
  const offset = first ? Math.sign(alongU) * body.hw : Math.sign(alongV) * body.hh;
  const span = first ? body.hh : body.hw;
  return { x: body.x + ax * offset, y: body.y + ay * offset, dx: tx * span, dy: ty * span };
}

function contactPoint(reference, incident, nx, ny) {
  const ref = face(reference, nx, ny);
  const edge = face(incident, -nx, -ny);
  const tx = -ny;
  const ty = nx;
  const span = Math.abs(dot(ref.dx, ref.dy, tx, ty));
  const offset = dot(edge.x - ref.x, edge.y - ref.y, tx, ty);
  const slope = dot(edge.dx, edge.dy, tx, ty);
  const tA = slope ? clamp((-span - offset) / slope, -1, 1) : -1;
  const tB = slope ? clamp((span - offset) / slope, -1, 1) : 1;
  const depth = dot(edge.x - ref.x, edge.y - ref.y, nx, ny);
  const tilt = dot(edge.dx, edge.dy, nx, ny);
  const tPlane = tilt ? clamp(-depth / tilt, Math.min(tA, tB), Math.max(tA, tB)) : 0;
  const tDeep = tilt > 0 ? Math.min(tA, tB) : Math.max(tA, tB);
  const along = Math.abs(tilt) < .02 ? (tA + tB) / 2 : (tPlane + tDeep) / 2;
  return { x: edge.x + edge.dx * along, y: edge.y + edge.dy * along };
}

function push(body, nx, ny, lever, strength) {
  if (!body.mass) return;
  body.vx += nx * strength * body.mass;
  body.vy += ny * strength * body.mass;
  body.spin += lever * strength * body.inertia;
}

function impulse(body, other, point, nx, ny, restitution, limit = Infinity) {
  const ax = point.x - body.x;
  const ay = point.y - body.y;
  const bx = point.x - other.x;
  const by = point.y - other.y;
  const vx = other.vx - other.spin * by - body.vx + body.spin * ay;
  const vy = other.vy + other.spin * bx - body.vy - body.spin * ax;
  const aLever = cross(ax, ay, nx, ny);
  const bLever = cross(bx, by, nx, ny);
  const mass = body.mass + other.mass + aLever ** 2 * body.inertia + bLever ** 2 * other.inertia;
  if (!mass) return 0;
  const speed = dot(vx, vy, nx, ny);
  const strength = clamp(-(1 + restitution) * speed / mass, limit === Infinity ? 0 : -limit, limit);
  push(body, nx, ny, aLever, -strength);
  push(other, nx, ny, bLever, strength);
  return strength;
}

function resolve(body, other, point, nx, ny, depth, bounce) {
  const mass = body.mass + other.mass;
  if (!mass) return;
  const normalSpeed = dot(other.vx - body.vx, other.vy - body.vy, nx, ny);
  const hit = impulse(body, other, point, nx, ny, normalSpeed < -80 ? bounce : 0);
  impulse(body, other, point, -ny, nx, 0, hit * .56);
  const correction = Math.max(depth - .12, 0) * .78 / mass;
  if (body.mass) {
    body.x -= nx * correction * body.mass;
    body.y -= ny * correction * body.mass;
  }
  if (other.mass) {
    other.x += nx * correction * other.mass;
    other.y += ny * correction * other.mass;
  }
}

function collide(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) >= a.ex + b.ex || Math.abs(dy) >= a.ey + b.ey) return;
  let penetration = Infinity;
  let nx, ny, reference;
  for (const body of [a, b]) {
    for (const [ux, uy] of body.axes) {
      const projection = dot(dx, dy, ux, uy);
      const overlap = extent(a, ux, uy) + extent(b, ux, uy) - Math.abs(projection);
      if (overlap <= 0) return;
      if (overlap < penetration) {
        penetration = overlap;
        reference = body;
        nx = projection < 0 ? -ux : ux;
        ny = projection < 0 ? -uy : uy;
      }
    }
  }
  const point = reference === a ? contactPoint(a, b, nx, ny) : contactPoint(b, a, -nx, -ny);
  resolve(a, b, point, nx, ny, penetration, .22);
}

const WALL = Object.freeze({ x: 0, y: 0, vx: 0, vy: 0, spin: 0, mass: 0, inertia: 0 });

function hitWall(body, nx, ny, depth) {
  if (depth <= 0) return;
  const edge = face(body, nx, ny);
  const tilt = dot(edge.dx, edge.dy, nx, ny);
  const along = Math.abs(tilt) < .15 ? 0 : Math.sign(tilt);
  // The wall has zero inverse mass and inertia. resolve leaves it stationary.
  resolve(body, WALL, { x: edge.x + edge.dx * along, y: edge.y + edge.dy * along }, nx, ny, depth, .32);
}

function hitBounds(body, room) {
  if (!body.mass) return;
  const { left, top, right, bottom } = bounds(body, room);
  hitWall(body, -1, 0, left - body.x);
  hitWall(body, 1, 0, body.x - right);
  hitWall(body, 0, -1, top - body.y);
  hitWall(body, 0, 1, body.y - bottom);
}

function step(bodies, room) {
  for (const body of bodies) {
    if (!body.mass) continue;
    body.vx *= .994;
    body.vy = body.vy * .998 + 1150 * STEP;
    body.spin *= .984;
    body.x += body.vx * STEP;
    body.y += body.vy * STEP;
    orient(body, body.angle + body.spin * STEP);
  }
  // Sweep along X so separated cards never reach the oriented box test.
  const sweep = [...bodies];
  for (let pass = 0; pass < 3; pass++) {
    sweep.sort((a, b) => a.x - a.ex - (b.x - b.ex));
    for (let index = 0; index < sweep.length; index++) {
      const a = sweep[index];
      for (let next = index + 1; next < sweep.length; next++) {
        const b = sweep[next];
        if (b.x - b.ex > a.x + a.ex + 4) break;
        collide(a, b);
      }
    }
    for (const body of bodies) hitBounds(body, room);
  }
}

function draw(body) {
  const transform = `translate(${body.x.toFixed(3)}px, ${body.y.toFixed(3)}px) translate(-50%, -50%) rotate(${body.angle.toFixed(5)}rad)`;
  if (body.transform === transform) return;
  if (!body.transform) body.node.setAttribute("data-ready", "");
  body.transform = transform;
  body.node.style.transform = transform;
}

function placeNew(body, index, room, reduced) {
  const slot = index % room.columns;
  const column = Math.floor((room.columns - 1) / 2) + (slot % 2 ? (slot + 1) / 2 : -slot / 2);
  const row = Math.floor(index / room.columns);
  body.x = room.width / 2 + (column - (room.columns - 1) / 2) * room.pitchX;
  body.y = room.height - EDGE - body.hh - row * room.pitchY;
  orient(body, reduced ? 0 : (index % 2 ? .18 : -.16));
  if (!reduced) {
    body.y -= 96;
    body.vx = index % 2 ? -28 : 32;
    body.spin = index % 2 ? -.65 : .7;
  }
  keepInside(body, room);
}

export function mountPile(parent, { onRestore, shakeLabel = "", restoreLabel = "" } = {}) {
  const document = parent.ownerDocument;
  const view = document.defaultView;
  const motion = view.matchMedia("(prefers-reduced-motion: reduce)");
  const stage = document.createElement("div");
  stage.className = "lumi-pile";
  stage.setAttribute("role", "list");
  const shakeButton = document.createElement("button");
  shakeButton.className = "lumi-pile-shake";
  shakeButton.type = "button";
  shakeButton.textContent = shakeLabel;
  shakeButton.setAttribute("aria-label", shakeLabel);
  parent.hidden = true;
  parent.append(shakeButton);
  parent.append(stage);

  const bodies = new Map();
  let room, grab, frame, lastTime;
  let reviewSize = true;
  let intersecting = false;
  let pageActive = true;
  let disposed = false;
  let moving = false;
  let dirty = false;
  let elapsed = 0;
  let quiet = 0;
  let carry = 0;

  const listeners = new AbortController();
  const { signal } = listeners;
  const resize = new view.ResizeObserver(() => {
    reviewSize = true;
    schedule();
  });
  const intersection = new view.IntersectionObserver(([entry]) => {
    intersecting = entry.isIntersecting;
    updateActivity();
  });

  function isActive() {
    return !disposed && pageActive && bodies.size > 0 && intersecting && stage.isConnected &&
      document.visibilityState === "visible";
  }

  function schedule() {
    if (frame === undefined && isActive() && (reviewSize || moving)) {
      frame = view.requestAnimationFrame(render);
    }
  }

  function pause() {
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    frame = lastTime = undefined;
    carry = 0;
  }

  function updateActivity() {
    if (isActive()) schedule();
    else {
      pause();
      release(false);
    }
  }

  function wake() {
    moving = true;
    elapsed = quiet = 0;
    schedule();
  }

  function persist() {
    if (!dirty || !room || !bodies.size) return;
    if ([...bodies.values()].some(body => !body.axes)) return;
    dirty = false;
    savePositions(Object.fromEntries([...bodies].map(([id, body]) => [id, pack(body, room)])));
  }

  function sleep() {
    for (const body of bodies.values()) {
      stopBody(body);
      if (body.axes) {
        keepInside(body, room);
        draw(body);
      }
    }
    moving = false;
    lastTime = undefined;
    carry = 0;
    if (!grab) persist();
  }

  function layout() {
    const width = stage.clientWidth;
    if (width <= 2 * EDGE) return false;
    const cardWidth = Math.min(width - 2 * EDGE, clamp(Math.round(width * .29), 110, 178));
    const cardHeight = 68;
    const pitchX = cardWidth + 18;
    const pitchY = cardHeight + 16;
    const columns = Math.max(1, Math.floor((width - 2 * EDGE + 18) / pitchX));
    stage.style.minHeight = `${Math.ceil(bodies.size / columns) * pitchY + 2 * EDGE + 26}px`;
    const height = stage.clientHeight;
    if (!height) return false;

    const oldRoom = room;
    const resized = oldRoom && (oldRoom.width !== width || oldRoom.height !== height);
    room = { width, height, pitchX, pitchY, columns };
    stage.style.setProperty("--lumi-pile-card-width", `${cardWidth}px`);
    stage.style.setProperty("--lumi-pile-card-height", `${cardHeight}px`);
    if (resized) release(false);

    let index = 0;
    for (const body of bodies.values()) {
      const fresh = !body.axes;
      const saved = fresh ? body.saved : resized && pack(body, oldRoom);
      body.hw = cardWidth / 2;
      body.hh = cardHeight / 2;
      if (body.mass) body.inertia = 3 / (body.hw ** 2 + body.hh ** 2);
      if (saved) unpack(body, room, saved);
      else if (fresh) {
        placeNew(body, index, room, motion.matches);
        dirty = true;
        moving ||= !motion.matches;
        elapsed = quiet = 0;
      }
      body.saved = null;
      draw(body);
      index++;
    }
    if (!moving && !grab) persist();
    return true;
  }

  function render(now) {
    frame = undefined;
    if (!isActive()) return;
    if (reviewSize) {
      reviewSize = false;
      if (!layout()) return;
    }
    if (moving) {
      carry += Math.min(Math.max((now - (lastTime ?? now)) / 1000, 0), 1 / 24);
      lastTime = now;
      const group = [...bodies.values()];
      while (carry >= STEP) {
        step(group, room);
        if (grab) stopBody(grab.body);
        carry -= STEP;
        elapsed += STEP;
        const still = group.every(body => Math.hypot(body.vx, body.vy) < 14 && Math.abs(body.spin) < .19);
        quiet = still ? quiet + STEP : 0;
      }
      for (const body of group) draw(body);
      if (quiet >= .35 || elapsed >= 7) sleep();
    }
    schedule();
  }

  function syncCards() {
    if (disposed) return;
    const cards = new Map();
    for (const { id, text } of getCards()) {
      if ((typeof id === "string" || typeof id === "number") && typeof text === "string") {
        cards.set(String(id), text);
      }
    }
    let removed = false;
    for (const [id, body] of bodies) {
      if (cards.has(id)) continue;
      if (grab?.body === body) release(false);
      body.node.remove();
      bodies.delete(id);
      removed = true;
    }
    let changed = removed;
    let positions;
    for (const [id, text] of cards) {
      let body = bodies.get(id);
      if (!body) {
        positions ??= getPositions() ?? {};
        const stored = Object.hasOwn(positions, id) ? positions[id] : null;
        const saved = stored && [stored.x, stored.y, stored.angle].every(Number.isFinite) ? stored : null;
        const node = document.createElement("div");
        node.className = "lumi-pile-card";
        node.setAttribute("role", "listitem");
        node.dataset.id = id;
        const label = document.createElement("span");
        label.className = "lumi-pile-text";
        const restoreButton = document.createElement("button");
        restoreButton.className = "lumi-pile-restore";
        restoreButton.type = "button";
        restoreButton.textContent = restoreLabel;
        restoreButton.setAttribute("aria-label", `${restoreLabel}: ${text}`);
        restoreButton.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          onRestore?.(id);
        }, { signal });
        node.append(label, restoreButton);
        body = { node, label, restoreButton, saved, mass: 1 };
        stopBody(body);
        bodies.set(id, body);
        stage.append(node);
        changed = true;
      }
      if (body.label.textContent !== text) {
        body.label.textContent = text;
        body.node.title = text;
        body.node.dir = "auto";
        body.restoreButton.setAttribute("aria-label", `${restoreLabel}: ${text}`);
      }
    }
    parent.hidden = !bodies.size;
    if (!bodies.size) {
      room = undefined;
      moving = dirty = false;
      pause();
      return;
    }
    if (changed) reviewSize = true;
    if (removed && !motion.matches) {
      dirty = true;
      wake();
    }
    schedule();
  }

  function point(event) {
    const rect = stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function startGrab(event, body) {
    if (event.button !== 0 || !event.isPrimary || grab || !isActive() || !body?.axes) return;
    const { x, y } = point(event);
    const dx = x - body.x;
    const dy = y - body.y;
    const [[c, s]] = body.axes;
    stage.setPointerCapture(event.pointerId);
    event.preventDefault();
    grab = { body, id: event.pointerId, u: dot(dx, dy, c, s), v: cross(c, s, dx, dy),
      x, y, at: event.timeStamp, changed: moving, velocity: { vx: 0, vy: 0, spin: 0 } };
    body.mass = body.inertia = 0;
    stopBody(body);
    body.node.setAttribute("data-held", "");
  }

  function moveGrab(event) {
    if (event.pointerId !== grab?.id) return;
    const body = grab.body;
    const { x, y } = point(event);
    if (x === grab.x && y === grab.y) return;
    const dt = clamp((event.timeStamp - grab.at) / 1000, .008, .08);
    const vx = clamp((x - grab.x) / dt, -1650, 1650);
    const vy = clamp((y - grab.y) / dt, -1650, 1650);
    const [[c, s]] = body.axes;
    const dx = grab.u * c - grab.v * s;
    const dy = grab.u * s + grab.v * c;
    const spin = clamp(cross(dx, dy, vx, vy) / (body.hw ** 2 + body.hh ** 2), -8, 8);
    if (!motion.matches) orient(body, body.angle + spin * dt * .35);
    const [[cos, sin]] = body.axes;
    body.x = x - (grab.u * cos - grab.v * sin);
    body.y = y - (grab.u * sin + grab.v * cos);
    keepInside(body, room);
    const velocity = { vx, vy, spin };
    Object.assign(body, velocity);
    Object.assign(grab, { x, y, at: event.timeStamp, changed: true, velocity });
    dirty = true;
    draw(body);
    if (!motion.matches) wake();
  }

  function release(throwCard) {
    if (!grab) return;
    const { body, id, changed, velocity } = grab;
    grab = undefined;
    body.mass = 1;
    body.inertia = 3 / (body.hw ** 2 + body.hh ** 2);
    body.node.removeAttribute("data-held");
    if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    if (throwCard) Object.assign(body, velocity);
    else stopBody(body);
    if (changed && !motion.matches) wake();
    if (changed && motion.matches && !reviewSize) persist();
  }

  function shake() {
    if (!isActive()) return;
    release(false);
    if (reviewSize && !layout()) return;
    const group = [...bodies.values()];
    if (motion.matches) {
      const poses = group.map(body => ({ x: body.x, y: body.y, angle: body.angle }));
      if (group.length > 1) {
        group.forEach((body, index) => {
          const pose = poses[(index + 1) % poses.length];
          body.x = pose.x;
          body.y = pose.y;
          orient(body, pose.angle);
          draw(body);
        });
      }
      dirty = true;
      persist();
      return;
    }
    group.forEach((body, index) => {
      body.vx = index % 2 ? 300 : -300;
      body.vy = -260 - (index % 3) * 55;
      body.spin = index % 2 ? 4 : -4;
    });
    dirty = true;
    wake();
  }

  shakeButton.addEventListener("click", shake, { signal });

  stage.addEventListener("pointerdown", event => {
    const card = event.target.closest?.(".lumi-pile-card") ??
      (event.target.className === "lumi-pile-card" ? event.target : null);
    const body = bodies.get(card?.dataset?.id);
    if (event.target.closest?.("button") || event.target.className?.includes("lumi-pile-restore")) return;
    startGrab(event, body);
  }, { signal });
  stage.addEventListener("pointermove", moveGrab, { signal });
  stage.addEventListener("pointerup", event => {
    if (event.pointerId !== grab?.id) return;
    moveGrab(event);
    release(!motion.matches && event.timeStamp - grab.at < 75);
  }, { signal });
  for (const type of ["pointercancel", "lostpointercapture"]) {
    stage.addEventListener(type, event => {
      if (event.pointerId === grab?.id) release(false);
    }, { signal });
  }
  document.addEventListener("visibilitychange", updateActivity, { signal });
  view.addEventListener("pagehide", () => { pageActive = false; updateActivity(); }, { signal });
  view.addEventListener("pageshow", () => { pageActive = true; updateActivity(); }, { signal });
  motion.addEventListener("change", () => {
    if (motion.matches) {
      release(false);
      sleep();
      pause();
    }
    schedule();
  }, { signal });

  const unsubscribe = subscribe(syncCards);
  syncCards();
  resize.observe(stage);
  intersection.observe(stage);
  return () => {
    if (disposed) return;
    disposed = true;
    pause();
    release(false);
    listeners.abort();
    resize.disconnect();
    intersection.disconnect();
    unsubscribe();
    stage.remove();
    shakeButton.remove();
    parent.hidden = true;
  };
}
