import type { PublicAgent, Status } from "@ngantor/core";
import Phaser from "phaser";
import { TILE } from "./art";
import { baseZoom, spotFor, walkSteps } from "./layout";
import { keyOf, type OfficeMap, type Tile } from "./map";
import { safeStatus } from "./panel";
import {
  type Icon,
  iconKey,
  personKey,
  registerTextures,
  SCREEN_KEYS,
  SELECT_KEY,
  screenPos,
  shirtPalette,
  type Variant,
} from "./sprites";
import type { Store, StoreEvent } from "./store";
import { stackTags, type TagBox } from "./tags";

const WALK_PX_PER_S = 48;
const STEP_MS = 150;
const BLINK_MS = 300;
const PAN_MS = 400;
const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const TAP_SLOP_PX = 6;
const PICK_RADIUS = 14;
const RING_COLOR = 0xf08c2e;
const RING_PULSE_MS = 700;
const RING_SIZE = 14;
// Centre of the 10 px hand bubble, which sits at (+9, -8) from the sprite.
const RING_OFFSET = { x: 14, y: -3 };

const ICON: Partial<Record<Status, Icon>> = {
  coding: "dots",
  research: "book",
  command: "term",
  meeting: "talk",
  message: "mail",
  tool: "gear",
  error: "bang",
  idle: "zz",
  waiting: "hand",
};
const SCREEN_ON: ReadonlySet<Status> = new Set([
  "coding",
  "command",
  "message",
  "tool",
  "active",
  "waiting",
  "arrived",
]);
const MAP_KEY = "office";
const TILESET_KEY = "office-tiles";
const TILESET_URL = "/map/tileset.png";
const TILESET_NAME = "office";

export { stageHeight } from "./layout";

interface Actor {
  agent: PublicAgent;
  sprite: Phaser.GameObjects.Image;
  bubble: Phaser.GameObjects.Image;
  // Ring around the hand bubble while waiting; created and torn down with the status.
  ring: { shape: Phaser.GameObjects.Ellipse; pulse: Phaser.Tweens.Tween | null } | null;
  tag: HTMLSpanElement;
  // Tag size, measured once per text; reading offsetWidth every frame would force layout.
  tagSize: { text: string; w: number; h: number } | null;
  target: Tile;
  tween: Phaser.Tweens.Tween | null;
  // Bumped on every new walk so callbacks of an abandoned walk do nothing.
  walk: number;
  leaving: boolean;
  variant: Variant;
}

export interface OfficeOptions {
  parent: HTMLElement;
  tags: HTMLElement;
  store: Store;
  onSelect: (id: string | null) => void;
  // Called when the office cannot be drawn although the map parsed (e.g. the tileset image failed).
  onError: (err: Error) => void;
  map: OfficeMap;
  // The same document `map` was parsed from, handed to Phaser's Tiled loader.
  mapJson: unknown;
}

export interface Office {
  select(id: string | null): void;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const variantFor = (a: PublicAgent): Variant => {
  if (a.parentId !== null) return "sub";
  if (a.desk === null) return "guest";
  return `s${a.desk % shirtPalette().length}` as Variant;
};

const tagText = (a: PublicAgent) => (a.project ? `${a.name} · ${a.project}` : a.name);

class OfficeScene extends Phaser.Scene {
  private actors = new Map<string, Actor>();
  private screens: Phaser.GameObjects.Image[] = [];
  private marker!: Phaser.GameObjects.Image;
  private selected: string | null = null;
  private seeded = false;
  private created = false;
  private readonly worldW: number;
  private readonly worldH: number;
  // Spots where the character faces away from the viewer: chairs, bookshelf, coffee counter.
  private readonly facingUp: Set<string>;
  private center: { x: number; y: number };
  private userZoomed = false;
  private panTween: Phaser.Tweens.Tween | null = null;
  private pinch: { dist: number; zoom: number } | null = null;

  constructor(private readonly opts: OfficeOptions) {
    super("office");
    const { map } = opts;
    this.worldW = map.w * map.tile;
    this.worldH = map.h * map.tile;
    this.center = { x: this.worldW / 2, y: this.worldH / 2 };
    this.facingUp = new Set([...map.desks, ...map.spots.shelf, ...map.spots.coffee].map(keyOf));
  }

  preload(): void {
    // A missing PNG comes back from the Worker as the SPA page, which fails to decode: same event.
    this.load.on(Phaser.Loader.Events.FILE_LOAD_ERROR, (file: Phaser.Loader.File) => {
      if (file.key === TILESET_KEY) this.opts.onError(new Error(`${TILESET_URL} failed to load`));
    });
    this.load.image(TILESET_KEY, TILESET_URL);
  }

  create(): void {
    registerTextures(this);
    this.drawFloor();
    this.screens = this.opts.map.desks.map((chair) => {
      const [x, y] = screenPos(chair);
      return this.add.image(x, y, SCREEN_KEYS.off).setOrigin(0, 0).setDepth(1);
    });
    this.marker = this.add.image(0, 0, SELECT_KEY).setOrigin(0, 0).setVisible(false);

    this.setupCamera();
    this.setupInput();

    const unsubscribe = this.opts.store.subscribe((e) => this.onStore(e));
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, unsubscribe);
    this.events.on(Phaser.Scenes.Events.RENDER, () => this.placeTags());
    if (this.opts.store.agents.size > 0) this.onStore({ type: "snapshot" });
    this.created = true;
    if (this.selected) this.panTo(this.selected);
  }

  private drawFloor(): void {
    this.cache.tilemap.add(MAP_KEY, {
      format: Phaser.Tilemaps.Formats.TILED_JSON,
      data: this.opts.mapJson,
    });
    const tilemap = this.make.tilemap({ key: MAP_KEY });
    const tileset = tilemap.addTilesetImage(TILESET_NAME, TILESET_KEY);
    if (!tileset) {
      this.opts.onError(new Error("office map: tileset image could not be used"));
      return;
    }
    tilemap.createLayer("floor", tileset, 0, 0);
  }

  // ---- store → actors ----

  private onStore(e: StoreEvent): void {
    const agents = this.opts.store.agents;
    if (e.type === "snapshot") {
      const instant = !this.seeded;
      this.seeded = true;
      for (const id of [...this.actors.keys()]) if (!agents.has(id)) this.leave(id);
      for (const a of agents.values()) this.upsert(a, instant);
    } else if (e.type === "upsert" && e.id !== undefined) {
      const a = agents.get(e.id);
      if (a) this.upsert(a, false);
    } else if (e.type === "leave" && e.id !== undefined) {
      this.leave(e.id);
    }
  }

  private occupiedBy(others: string): Set<string> {
    const out = new Set<string>();
    for (const [id, actor] of this.actors) {
      if (id !== others && !actor.leaving) out.add(keyOf(actor.target));
    }
    return out;
  }

  private upsert(agent: PublicAgent, instant: boolean): void {
    const existing = this.actors.get(agent.id);
    const occupied = this.occupiedBy(agent.id);
    if (existing) {
      const prev = existing.agent;
      const keep =
        !existing.leaving &&
        prev.spot === agent.spot &&
        prev.desk === agent.desk &&
        !occupied.has(keyOf(existing.target));
      existing.agent = agent;
      existing.leaving = false;
      existing.variant = variantFor(agent);
      existing.tag.textContent = tagText(agent);
      existing.tag.classList.toggle("sub", agent.parentId !== null);
      if (!keep) this.moveTo(existing, spotFor(agent, occupied, this.opts.map), instant);
      return;
    }

    const { map } = this.opts;
    const start = instant ? spotFor(agent, occupied, map) : map.door;
    const variant = variantFor(agent);
    const sprite = this.add
      .image(start[0] * TILE, start[1] * TILE, personKey(variant, "front0"))
      .setOrigin(0, 0);
    const bubble = this.add.image(0, 0, iconKey("dots")).setOrigin(0, 0).setVisible(false);
    const tag = document.createElement("span");
    tag.className = agent.parentId !== null ? "tag sub" : "tag";
    tag.textContent = tagText(agent);
    this.opts.tags.append(tag);
    const actor: Actor = {
      agent,
      sprite,
      bubble,
      ring: null,
      tag,
      tagSize: null,
      target: start,
      tween: null,
      walk: 0,
      leaving: false,
      variant,
    };
    this.actors.set(agent.id, actor);
    if (!instant) this.moveTo(actor, spotFor(agent, occupied, map), false);
  }

  private leave(id: string): void {
    const actor = this.actors.get(id);
    if (!actor || actor.leaving) return;
    actor.leaving = true;
    if (this.selected === id) this.opts.onSelect(null);
    this.moveTo(actor, this.opts.map.door, false, () => this.destroyActor(id));
  }

  private addRing(actor: Actor): void {
    const shape = this.add
      .ellipse(0, 0, RING_SIZE, RING_SIZE)
      .setStrokeStyle(1, RING_COLOR)
      .setOrigin(0.5, 0.5);
    // Read at creation so a change of the OS setting applies to the next ring.
    const pulse = reducedMotion()
      ? null
      : this.tweens.add({
          targets: shape,
          alpha: 0.35,
          duration: RING_PULSE_MS,
          yoyo: true,
          repeat: -1,
        });
    actor.ring = { shape, pulse };
  }

  private dropRing(actor: Actor): void {
    actor.ring?.pulse?.stop();
    actor.ring?.shape.destroy();
    actor.ring = null;
  }

  private destroyActor(id: string): void {
    const actor = this.actors.get(id);
    if (!actor) return;
    actor.walk++;
    actor.tween?.stop();
    actor.sprite.destroy();
    actor.bubble.destroy();
    this.dropRing(actor);
    actor.tag.remove();
    this.actors.delete(id);
  }

  // Walks tile by tile along a path that avoids blocked tiles. A new target cancels the current
  // walk and re-routes from the tile the character is on at that moment.
  private moveTo(actor: Actor, tile: Tile, instant: boolean, done?: () => void): void {
    actor.target = tile;
    const walk = ++actor.walk;
    actor.tween?.stop();
    actor.tween = null;
    const steps =
      instant || reducedMotion() ? [] : walkSteps(this.opts.map, actor.sprite, tile, WALK_PX_PER_S);
    if (steps.length === 0) {
      actor.sprite.setPosition(tile[0] * TILE, tile[1] * TILE);
      done?.();
      return;
    }
    const next = (i: number) => {
      if (walk !== actor.walk) return;
      const step = steps[i];
      if (!step) {
        actor.tween = null;
        done?.();
        return;
      }
      actor.tween = this.tweens.add({
        targets: actor.sprite,
        x: step.x,
        y: step.y,
        duration: step.ms,
        ease: "Linear",
        onComplete: () => next(i + 1),
      });
    };
    next(0);
  }

  // ---- per frame ----

  update(time: number): void {
    const still = reducedMotion();
    const deskUser = new Map<number, Actor>();
    for (const actor of this.actors.values()) {
      const { sprite, bubble, agent } = actor;
      const moving = actor.tween !== null;
      const facingUp = !moving && this.facingUp.has(keyOf(actor.target));
      const pose = moving
        ? Math.floor(time / STEP_MS) % 2
          ? "front1"
          : "front0"
        : facingUp
          ? "back"
          : "front0";
      sprite.setTexture(personKey(actor.variant, pose)).setDepth(10 + sprite.y);

      const icon = ICON[safeStatus(agent.status)];
      bubble.setVisible(!moving && !actor.leaving && icon !== undefined);
      if (icon) bubble.setTexture(iconKey(icon));
      bubble.setPosition(sprite.x + 9, sprite.y - 8).setDepth(1000 + sprite.y);
      const waiting = !actor.leaving && safeStatus(agent.status) === "waiting";
      if (waiting && !actor.ring) this.addRing(actor);
      else if (!waiting && actor.ring) this.dropRing(actor);
      actor.ring?.shape
        .setPosition(sprite.x + RING_OFFSET.x, sprite.y + RING_OFFSET.y)
        .setDepth(1000 + sprite.y);

      if (agent.desk !== null && !moving && !actor.leaving) {
        const chair = this.opts.map.desks[agent.desk];
        if (chair && keyOf(chair) === keyOf(actor.target)) deskUser.set(agent.desk, actor);
      }
    }

    this.screens.forEach((screen, i) => {
      const user = deskUser.get(i);
      const status = user ? safeStatus(user.agent.status) : null;
      let key = SCREEN_KEYS.off;
      if (status === "error") {
        key = still || Math.floor(time / BLINK_MS) % 2 ? SCREEN_KEYS.err : SCREEN_KEYS.errDim;
      } else if (status && SCREEN_ON.has(status)) key = SCREEN_KEYS.on;
      screen.setTexture(key);
    });

    const sel = this.selected ? this.actors.get(this.selected) : undefined;
    this.marker.setVisible(sel !== undefined);
    if (sel)
      this.marker.setPosition(sel.sprite.x + 2, sel.sprite.y + 13).setDepth(9 + sel.sprite.y);
  }

  // Runs after the camera has rendered, so worldView matches what is on screen this frame.
  private placeTags(): void {
    const cam = this.cameras.main;
    const view = cam.worldView;
    const shown: { actor: Actor; box: TagBox }[] = [];
    for (const [id, actor] of this.actors) {
      const sx = (actor.sprite.x + TILE / 2 - view.x) * cam.zoom;
      const sy = (actor.sprite.y + TILE - view.y) * cam.zoom + 2;
      const inside = sx > -40 && sx < cam.width + 40 && sy > -20 && sy < cam.height + 20;
      actor.tag.hidden = !inside;
      actor.tag.classList.toggle("sel", id === this.selected);
      if (!inside) continue;
      const text = actor.tag.textContent ?? "";
      if (actor.tagSize?.text !== text) {
        actor.tagSize = { text, w: actor.tag.offsetWidth, h: actor.tag.offsetHeight };
      }
      const { w, h } = actor.tagSize;
      shown.push({
        actor,
        box: { x: Math.round(sx), y: Math.round(sy), w, h, pinned: id === this.selected },
      });
    }
    const offsets = stackTags(shown.map((s) => s.box));
    shown.forEach(({ actor, box }, i) => {
      actor.tag.style.transform = `translate(${box.x}px, ${box.y + (offsets[i] ?? 0)}px) translateX(-50%)`;
    });
  }

  // ---- camera ----

  private setupCamera(): void {
    const cam = this.cameras.main;
    cam.setRoundPixels(true);
    cam.setZoom(baseZoom(this.scale.width, this.opts.map));
    this.applyCenter();
    this.scale.on(Phaser.Scale.Events.RESIZE, () => {
      if (!this.userZoomed) cam.setZoom(baseZoom(this.scale.width, this.opts.map));
      this.applyCenter();
    });
  }

  // Keeps the world in view: centred on an axis where it fits, clamped to its edges where it does not.
  private applyCenter(): void {
    const cam = this.cameras.main;
    const halfW = cam.width / cam.zoom / 2;
    const halfH = cam.height / cam.zoom / 2;
    const clamp = (v: number, half: number, size: number) =>
      half * 2 >= size ? size / 2 : Phaser.Math.Clamp(v, half, size - half);
    this.center.x = clamp(this.center.x, halfW, this.worldW);
    this.center.y = clamp(this.center.y, halfH, this.worldH);
    cam.centerOn(this.center.x, this.center.y);
  }

  private setZoom(z: number): void {
    const zoom = Phaser.Math.Clamp(Math.round(z), MIN_ZOOM, MAX_ZOOM);
    if (zoom === this.cameras.main.zoom) return;
    this.userZoomed = true;
    this.cameras.main.setZoom(zoom);
    this.applyCenter();
  }

  panTo(id: string): void {
    const actor = this.actors.get(id);
    if (!actor) return;
    this.panTween?.stop();
    const x = actor.sprite.x + TILE / 2;
    const y = actor.sprite.y + TILE / 2;
    if (reducedMotion()) {
      this.center = { x, y };
      this.applyCenter();
      return;
    }
    this.panTween = this.tweens.add({
      targets: this.center,
      x,
      y,
      duration: PAN_MS,
      ease: "Sine.easeInOut",
      onUpdate: () => this.applyCenter(),
    });
  }

  select(id: string | null): void {
    this.selected = id;
    if (id && this.created) this.panTo(id);
  }

  // ---- input ----

  private setupInput(): void {
    this.input.addPointer(1);
    let downAt: { x: number; y: number } | null = null;

    this.input.on(Phaser.Input.Events.POINTER_DOWN, (p: Phaser.Input.Pointer) => {
      downAt = { x: p.x, y: p.y };
      const [a, b] = [this.input.pointer1, this.input.pointer2];
      if (a.isDown && b.isDown) {
        this.pinch = {
          dist: Phaser.Math.Distance.BetweenPoints(a, b),
          zoom: this.cameras.main.zoom,
        };
      }
    });

    this.input.on(Phaser.Input.Events.POINTER_MOVE, (p: Phaser.Input.Pointer) => {
      const [a, b] = [this.input.pointer1, this.input.pointer2];
      if (this.pinch && a.isDown && b.isDown) {
        const dist = Phaser.Math.Distance.BetweenPoints(a, b);
        if (this.pinch.dist > 0) this.setZoom((this.pinch.zoom * dist) / this.pinch.dist);
        downAt = null;
        return;
      }
      if (!p.isDown) return;
      const cam = this.cameras.main;
      this.panTween?.stop();
      this.center.x -= (p.x - p.prevPosition.x) / cam.zoom;
      this.center.y -= (p.y - p.prevPosition.y) / cam.zoom;
      this.applyCenter();
    });

    this.input.on(Phaser.Input.Events.POINTER_UP, (p: Phaser.Input.Pointer) => {
      const pinching = this.pinch !== null;
      if (!this.input.pointer1.isDown || !this.input.pointer2.isDown) this.pinch = null;
      if (pinching || !downAt) return;
      const moved = Math.hypot(p.x - downAt.x, p.y - downAt.y);
      downAt = null;
      if (moved > TAP_SLOP_PX) return;
      this.opts.onSelect(this.pick(p.worldX, p.worldY));
    });

    this.input.on(
      Phaser.Input.Events.POINTER_WHEEL,
      (_p: Phaser.Input.Pointer, _over: unknown, _dx: number, dy: number) => {
        if (dy !== 0) this.setZoom(this.cameras.main.zoom + (dy < 0 ? 1 : -1));
      },
    );
  }

  private pick(wx: number, wy: number): string | null {
    let best: string | null = null;
    let bestDist = PICK_RADIUS;
    for (const [id, actor] of this.actors) {
      if (actor.leaving) continue;
      const d = Math.hypot(actor.sprite.x + TILE / 2 - wx, actor.sprite.y + TILE / 2 - wy);
      if (d < bestDist) {
        bestDist = d;
        best = id;
      }
    }
    return best;
  }
}

export function startOffice(opts: OfficeOptions): Office {
  const scene = new OfficeScene(opts);
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: opts.parent,
    backgroundColor: "#2a2d36",
    pixelArt: true,
    banner: false,
    audio: { noAudio: true },
    input: { mouse: { preventDefaultWheel: true } },
    scale: {
      mode: Phaser.Scale.RESIZE,
      width: opts.parent.clientWidth,
      height: opts.parent.clientHeight,
    },
    scene,
  });
  game.events.once(Phaser.Core.Events.READY, () => {
    game.canvas.setAttribute("role", "img");
    game.canvas.setAttribute("aria-label", "Denah kantor pixel dengan agent yang bekerja");
  });
  return {
    select: (id) => scene.select(id),
  };
}
