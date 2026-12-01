// Camera: maps between screen (viewport) pixels and board coordinates. Pure math.
//
// board → screen:  sx = (bx * scale) + x ;  sy = (by * scale) + y
// screen → board:  bx = (sx - x) / scale   ;  by = (sy - y) / scale

import { clampScale } from './state.js';

export class Camera {
  constructor(cam = { x: 0, y: 0, scale: 1 }) {
    this.x = cam.x;
    this.y = cam.y;
    this.scale = clampScale(cam.scale);
  }

  toBoard(sx, sy) {
    return { x: (sx - this.x) / this.scale, y: (sy - this.y) / this.scale };
  }

  toScreen(bx, by) {
    return { x: bx * this.scale + this.x, y: by * this.scale + this.y };
  }

  // Zoom keeping the board point under (sx, sy) fixed on screen.
  zoomAt(sx, sy, factor) {
    const next = clampScale(this.scale * factor);
    const f = next / this.scale;
    this.x = sx - (sx - this.x) * f;
    this.y = sy - (sy - this.y) * f;
    this.scale = next;
  }

  pan(dx, dy) {
    this.x += dx;
    this.y += dy;
  }

  // Put the board point (bx, by) at the centre of a viewport of vw × vh screen pixels,
  // leaving the scale alone. It is toScreen solved for x and y at one point:
  //   bx * scale + x = vw / 2   ⇒   x = vw / 2 - bx * scale
  centerOn(bx, by, vw, vh) {
    this.x = vw / 2 - bx * this.scale;
    this.y = vh / 2 - by * this.scale;
  }

  serialize() {
    return { x: this.x, y: this.y, scale: this.scale };
  }
}

export function cssTransform(cam) {
  return `translate(${cam.x}px, ${cam.y}px) scale(${cam.scale})`;
}
