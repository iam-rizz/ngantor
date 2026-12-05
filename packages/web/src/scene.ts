import type { PublicAgent, Status } from "@ngantor/core";
import Phaser from "phaser";
import { DESKS, DOOR, MAP, SPOTS, spotFor, TILE, type Tile, tileKey } from "./layout";
import { safeStatus } from "./panel";
import {
  type Icon,
  iconKey,
  OFFICE_KEY,
  personKey,
  registerTextures,
  SCREEN_KEYS,
  SELECT_KEY,
  SHIRTS,
  screenPos,
  type Variant,
} from "./sprites";
import type { Store, StoreEvent } from "./store";

const WORLD_W = MAP.w * TILE;
const WORLD_H = MAP.h * TILE;
const WALK_PX_PER_S = 48;
const STEP_MS = 150;
const BLINK_MS = 300;
const PAN_MS = 400;
const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const TAP_SLOP_PX = 6;
const PICK_RADIUS = 14;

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
// Spots where the character faces away from the viewer: chairs, bookshelf, coffee counter.
const FACING_UP = new Set([...DESKS, ...SPOTS.shelf, ...SPOTS.coffee].map(tileKey));

// The smallest integer zoom that is at least 2 and fills the stage width as far as integers allow.
export const baseZoom = (stageWidth: number) => Math.max(2, Math.floor(stageWidth / WORLD_W));
export const stageHeight = (stageWidth: number) => WORLD_H * baseZoom(stageWidth);

interface Actor {
  agent: PublicAgent;
  sprite: Phaser.GameObjects.Image;
  bubble: Phaser.GameObjects.Image;
  tag: HTMLSpanElement;
  target: Tile;
  tween: Phaser.Tweens.Tween | null;
  leaving: boolean;
  variant: Variant;
}

export interface OfficeOptions {
  parent: HTMLElement;
  tags: HTMLElement;
  store: Store;
  onSelect: (id: string | null) => void;
}

export interface Office {
  select(id: string | null): void;
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const variantFor = (a: PublicAgent): Variant => {
  if (a.parentId !== null) return "sub";
  if (a.desk === null) return "guest";
  return `s${a.desk % SHIRTS.length}` as Variant;
};

const tagText = (a: PublicAgent) => (a.project ? `${a.name} · ${a.project}` : a.name);

class OfficeScene extends Phaser.Scene {
  private actors = new Map<string, Actor>();
  private screens: Phaser.GameObjects.Image[] = [];
  private marker!: Phaser.GameObjects.Image;
  private selected: string | null = null;
  private seeded = false;
  private created = false;
  private center = { x: WORLD_W / 2, y: WORLD_H / 2 };
  private userZoomed = false;
  private panTween: Phaser.Tweens.Tween | null = null;
  private pinch: { dist: number; zoom: number } | null = null;

  constructor(private readonly opts: OfficeOptions) {
    super("office");
  }

  create(): void {
    registerTextures(this);
    this.add.image(0, 0, OFFICE_KEY).setOrigin(0, 0);
    this.screens = DESKS.map((chair) => {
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
      if (id !== others && !actor.leaving) out.add(tileKey(actor.target));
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
        !occupied.has(tileKey(existing.target));
      existing.agent = agent;
      existing.leaving = false;
      existing.variant = variantFor(agent);
      existing.tag.textContent = tagText(agent);
      existing.tag.classList.toggle("sub", agent.parentId !== null);
      if (!keep) this.moveTo(existing, spotFor(agent, occupied), instant);
      return;
    }

    const start = instant ? spotFor(agent, occupied) : DOOR;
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
      tag,
      target: start,
      tween: null,
      leaving: false,
      variant,
    };
    this.actors.set(agent.id, actor);
    if (!instant) this.moveTo(actor, spotFor(agent, occupied), false);
  }

  private leave(id: string): void {
    const actor = this.actors.get(id);
    if (!actor || actor.leaving) return;
    actor.leaving = true;
    if (this.selected === id) this.opts.onSelect(null);
    this.moveTo(actor, DOOR, false, () => this.destroyActor(id));
  }

  private destroyActor(id: string): void {
    const actor = this.actors.get(id);
    if (!actor) return;
    actor.tween?.stop();
    actor.sprite.destroy();
    actor.bubble.destroy();
    actor.tag.remove();
    this.actors.delete(id);
  }

  private moveTo(actor: Actor, tile: Tile, instant: boolean, done?: () => void): void {
    actor.target = tile;
    actor.tween?.stop();
    actor.tween = null;
    const x = tile[0] * TILE;
    const y = tile[1] * TILE;
    const dist = Math.hypot(x - actor.sprite.x, y - actor.sprite.y);
    if (instant || reducedMotion() || dist < 1) {
      actor.sprite.setPosition(x, y);
      done?.();
      return;
    }
    actor.tween = this.tweens.add({
      targets: actor.sprite,
      x,
      y,
      duration: (dist / WALK_PX_PER_S) * 1000,
      ease: "Linear",
      onComplete: () => {
        actor.tween = null;
        done?.();
      },
    });
  }

  // ---- per frame ----

  update(time: number): void {
    const still = reducedMotion();
    const deskUser = new Map<number, Actor>();
    for (const actor of this.actors.values()) {
      const { sprite, bubble, agent } = actor;
      const moving = actor.tween !== null;
      const facingUp = !moving && FACING_UP.has(tileKey(actor.target));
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

      if (agent.desk !== null && !moving && !actor.leaving) {
        const chair = DESKS[agent.desk];
        if (chair && tileKey(chair) === tileKey(actor.target)) deskUser.set(agent.desk, actor);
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
    for (const [id, actor] of this.actors) {
      const sx = (actor.sprite.x + TILE / 2 - view.x) * cam.zoom;
      const sy = (actor.sprite.y + TILE - view.y) * cam.zoom + 2;
      const inside = sx > -40 && sx < cam.width + 40 && sy > -20 && sy < cam.height + 20;
      actor.tag.hidden = !inside;
      actor.tag.classList.toggle("sel", id === this.selected);
      if (inside) {
        actor.tag.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px) translateX(-50%)`;
      }
    }
  }

  // ---- camera ----

  private setupCamera(): void {
    const cam = this.cameras.main;
    cam.setRoundPixels(true);
    cam.setZoom(baseZoom(this.scale.width));
    this.applyCenter();
    this.scale.on(Phaser.Scale.Events.RESIZE, () => {
      if (!this.userZoomed) cam.setZoom(baseZoom(this.scale.width));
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
    this.center.x = clamp(this.center.x, halfW, WORLD_W);
    this.center.y = clamp(this.center.y, halfH, WORLD_H);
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
