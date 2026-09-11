import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { BuildingType } from "./types";

// Original, vertex-colored miniature architecture. Parts are merged ONCE at
// startup, then instanced: detail never creates one draw call per component.
const C = { stone: 0xc4cbd0, light: 0xf0e8d4, trim: 0x8a969d, dark: 0x334650, glass: 0x62c4d3, gold: 0xd5a64e, roof: 0x3c6977, red: 0xb95644, green: 0x638568, deck: 0xb4a792, concrete: 0x7a878d };

class Model {
  private parts: THREE.BufferGeometry[] = [];

  part(geometry: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): void {
    geometry.rotateX(rx); geometry.rotateY(ry); geometry.rotateZ(rz);
    geometry.translate(x, y, z);
    const flat = geometry.index ? geometry.toNonIndexed() : geometry;
    if (flat !== geometry) geometry.dispose();
    const normals = flat.getAttribute("normal");
    const colors = new Float32Array(flat.getAttribute("position").count * 3);
    const base = new THREE.Color(color);
    for (let i = 0; i < normals.count; i += 1) {
      // Material-face contrast, not a sun or shadow. It is fixed in the model
      // and requires neither lights nor shadow maps on the globe.
      const shade = 0.8 + Math.max(0, normals.getY(i)) * 0.2;
      colors[i * 3] = base.r * shade; colors[i * 3 + 1] = base.g * shade; colors[i * 3 + 2] = base.b * shade;
    }
    flat.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    flat.deleteAttribute("uv");
    this.parts.push(flat);
  }

  box(w: number, h: number, d: number, x: number, y: number, z: number, color = C.stone, ry = 0): void {
    this.part(new THREE.BoxGeometry(w, h, d), color, x, y, z, 0, ry);
  }

  cylinder(r: number, h: number, x: number, y: number, z: number, color = C.stone, segments = 10, top = r): void {
    this.part(new THREE.CylinderGeometry(top, r, h, segments), color, x, y, z);
  }

  dome(r: number, x: number, y: number, z: number, color = C.roof): void {
    this.part(new THREE.SphereGeometry(r, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), color, x, y, z);
  }

  roof(w: number, h: number, d: number, x: number, y: number, z: number, color = C.roof): void {
    const geometry = new THREE.ConeGeometry(1, h, 4);
    geometry.rotateY(Math.PI / 4); geometry.scale(w / Math.SQRT2, 1, d / Math.SQRT2);
    this.part(geometry, color, x, y, z);
  }

  windows(w: number, y: number, z: number, x = 0): void {
    this.box(w, 2, 0.6, x, y, z, C.glass);
  }

  finish(scale: number): THREE.BufferGeometry {
    const merged = mergeGeometries(this.parts, false)!;
    for (const part of this.parts) part.dispose();
    merged.scale(scale, scale, scale);
    merged.computeBoundingBox(); merged.computeBoundingSphere();
    return merged;
  }
}

export function buildingModel(type: BuildingType): THREE.BufferGeometry {
  const m = new Model();
  const plinth = (): void => { m.box(48, 3, 38, 0, 1.5, 0, C.concrete); m.box(44, 1.5, 34, 0, 3.6, 0, C.light); };
  switch (type) {
    case "capital": {
      plinth();
      m.box(40, 12, 24, 0, 10, 0, C.light);
      m.box(20, 18, 25, 0, 15, 0, C.light);
      m.cylinder(9, 5, 0, 26, 0, C.stone, 12); m.dome(9.5, 0, 28, 0, C.gold);
      m.cylinder(0.7, 11, 0, 41, 0, C.gold, 6);
      m.box(8, 4, 0.8, 4, 44, 0, C.red);
      for (const x of [-16, -10, 10, 16]) m.cylinder(1.2, 12, x, 11, 13, C.light, 6);
      m.box(42, 2, 7, 0, 18, 13, C.stone); m.box(22, 2, 7, 0, 3, 19, C.stone);
      m.windows(13, 13, -12.4, -12); m.windows(13, 13, -12.4, 12);
      m.box(5, 9, 0.7, 0, 8.5, 12.7, C.dark);
      break;
    }
    case "city": {
      plinth();
      for (const [x, z, h, w] of [[-12, -6, 32, 12], [3, -7, 46, 13], [15, 6, 21, 11], [-8, 9, 17, 18]]) {
        m.box(w, h, 11, x, 4 + h / 2, z, C.stone);
        m.box(w + 1, 2, 12, x, h + 4, z, C.roof);
        for (let y = 10; y < h; y += 7) m.windows(w - 3, y, z + 5.7, x);
      }
      m.cylinder(0.6, 10, 3, 54, -7, C.trim, 5);
      break;
    }
    case "fortress": {
      m.box(46, 3, 40, 0, 1.5, 0, C.concrete);
      for (const z of [-14, 14]) m.box(40, 12, 5, 0, 8, z, C.stone);
      for (const x of [-18, 18]) m.box(5, 12, 30, x, 8, 0, C.stone);
      m.box(16, 22, 14, 0, 13, -2, C.trim); m.roof(19, 9, 17, 0, 28, -2);
      for (const x of [-18, 18]) for (const z of [-14, 14]) {
        m.box(9, 19, 9, x, 11, z, C.stone);
        for (const dx of [-3, 3]) for (const dz of [-3, 3]) m.box(3, 4, 3, x + dx, 22, z + dz, C.light);
      }
      m.box(6, 8, 0.8, 0, 6, 16.8, C.dark);
      break;
    }
    case "port": {
      m.box(44, 3, 17, 0, 1.5, -10, C.concrete);
      for (const x of [-18, 18]) { m.box(7, 3, 40, x, 1.5, 2, C.deck); for (const z of [0, 12, 20]) m.cylinder(1, 3, x, 4, z, C.dark, 5); }
      m.box(19, 10, 12, -7, 8, -10, C.light); m.roof(21, 5, 14, -7, 15.5, -10, C.red);
      m.box(3, 26, 3, 13, 16, -9, C.gold); m.box(3, 3, 31, 13, 29, 4, C.gold);
      m.cylinder(0.45, 17, 13, 20, 16, C.dark, 5); m.box(4, 2, 3, 13, 11, 16, C.trim);
      break;
    }
    case "university": {
      plinth();
      for (const x of [-14, 14]) { m.box(12, 12, 26, x, 10, 0, C.light); m.roof(15, 7, 29, x, 19.5, 0); m.windows(8, 12, 13.2, x); }
      m.box(18, 19, 18, 0, 13.5, -5, C.light); m.roof(22, 11, 22, 0, 28.5, -5);
      m.box(8, 8, 9, 0, 30, -5, C.stone); m.roof(11, 8, 12, 0, 37, -5, C.gold);
      for (const x of [-5, 0, 5]) m.cylinder(1, 10, x, 9, 6, C.light, 6);
      break;
    }
    case "market": {
      plinth();
      m.box(36, 10, 15, 0, 9, -6, C.light); m.roof(39, 7, 18, 0, 17.5, -6, C.red);
      for (const x of [-13, 0, 13]) {
        m.box(10, 4, 10, x, 6, 10, C.deck);
        for (const side of [-4, 4]) m.cylinder(0.5, 10, x + side, 9, 14, C.trim, 5);
        m.roof(12, 3, 12, x, 14, 10, x === 0 ? C.roof : C.gold);
      }
      break;
    }
    case "silo": {
      m.box(42, 3, 38, 0, 1.5, 0, C.concrete);
      m.cylinder(12, 3, -4, 4, 0, C.dark, 16); m.cylinder(10, 2, -4, 5, 0, C.trim, 16);
      m.cylinder(3.8, 23, -4, 17, 0, C.light, 10); m.cylinder(3.8, 10, -4, 33.5, 0, C.red, 10, 0);
      m.box(2, 29, 3, 4, 18, 0, C.gold); m.box(10, 2, 3, 0, 29, 0, C.gold);
      m.box(11, 7, 13, 14, 6, -9, C.green); m.windows(7, 8, -2.3, 14);
      break;
    }
    case "sam": {
      m.box(40, 3, 34, 0, 1.5, 0, C.concrete);
      m.box(26, 5, 17, 0, 6, 0, C.dark); m.cylinder(7, 4, 0, 10, 0, C.green);
      for (const x of [-7, 0, 7]) m.part(new THREE.CylinderGeometry(2, 2, 23, 6), C.green, x, 20, 0, Math.PI / 5);
      m.box(2, 21, 2, 15, 13, -8, C.trim);
      m.part(new THREE.SphereGeometry(7, 10, 4, 0, Math.PI * 2, 0, Math.PI / 2), C.glass, 15, 26, -8, Math.PI / 3);
      break;
    }
    case "archive": {
      plinth(); m.box(37, 17, 23, 0, 12, -2, C.light); m.roof(43, 10, 29, 0, 25.5, -2, C.gold);
      for (const x of [-15, -9, -3, 3, 9, 15]) m.cylinder(1.3, 16, x, 12, 13, C.light, 6);
      m.box(42, 3, 7, 0, 21, 13, C.stone); m.box(42, 2, 7, 0, 4, 19, C.stone);
      break;
    }
    case "exchange": {
      plinth(); m.box(36, 10, 26, 0, 9, 0, C.light);
      m.cylinder(12, 23, 0, 25, 0, C.glass, 8); m.cylinder(14, 3, 0, 37, 0, C.gold, 8);
      m.roof(22, 12, 22, 0, 44, 0, C.gold);
      for (let y = 19; y <= 33; y += 7) m.cylinder(12.5, 1, 0, y, 0, C.light, 8);
      break;
    }
    case "command": {
      plinth(); m.box(38, 13, 26, 0, 10.5, 0, C.trim);
      m.box(20, 11, 17, 0, 22, -2, C.stone); m.windows(17, 24, 6.8);
      m.box(9, 8, 9, 0, 31, -2, C.roof); m.cylinder(0.7, 17, 0, 42, -2, C.gold, 6);
      m.part(new THREE.TorusGeometry(5, 0.8, 4, 12), C.glass, 0, 42, -2);
      for (const x of [-14, 14]) m.cylinder(2, 15, x, 22, 5, C.gold, 6);
      break;
    }
    case "gardens": {
      m.box(48, 3, 40, 0, 1.5, 0, C.light);
      for (let tier = 0; tier < 3; tier += 1) {
        m.box(42 - tier * 12, 5, 34 - tier * 10, 0, 6 + tier * 7, 0, C.stone);
        m.box(40 - tier * 12, 2, 32 - tier * 10, 0, 9.5 + tier * 7, 0, C.green);
        for (const side of [-1, 1]) for (const z of [-9, 9]) m.dome(4, side * (17 - tier * 6), 11 + tier * 7, z * (1 - tier * 0.35), C.green);
      }
      m.cylinder(3, 7, 0, 28, 0, C.gold, 8); m.dome(5, 0, 32, 0, C.glass);
      break;
    }
    case "mars": {
      plinth(); m.cylinder(13, 2, 5, 5, 0, C.dark, 16);
      m.cylinder(4, 31, 5, 21, 0, C.light, 12); m.cylinder(4, 12, 5, 42.5, 0, C.red, 12, 0);
      for (const x of [0, 10]) m.cylinder(1.8, 18, x, 15, 0, C.stone, 7);
      m.box(4, 44, 5, -9, 25, -2, C.gold);
      for (let y = 8; y < 46; y += 8) m.box(13, 2, 6, -5, y, -2, C.trim);
      m.box(12, 6, 14, -14, 7, 8, C.light); m.dome(6, -14, 10, 8, C.glass);
      break;
    }
  }
  return m.finish(0.00065);
}

export function shipModel(kind: "fleet" | "trade" | "warship"): THREE.BufferGeometry {
  const m = new Model();
  // Local +Z is the bow; renderer aligns it with the water route tangent.
  const hull = new THREE.Shape();
  hull.moveTo(-9, -30); hull.lineTo(9, -30); hull.lineTo(11, 10); hull.lineTo(7, 27); hull.lineTo(0, 38); hull.lineTo(-7, 27); hull.lineTo(-11, 10); hull.closePath();
  const hullGeometry = new THREE.ExtrudeGeometry(hull, { depth: 7, bevelEnabled: false, steps: 1 });
  hullGeometry.rotateX(Math.PI / 2); hullGeometry.translate(0, 7, 0);
  m.part(hullGeometry, kind === "trade" ? C.red : kind === "fleet" ? C.green : C.dark);
  m.box(17, 1, 44, 0, 7.5, -5, kind === "warship" ? C.trim : C.deck);
  if (kind === "trade") {
    for (const x of [-4.5, 4.5]) for (const z of [-10, 2, 14]) {
      m.box(7.5, 6, 10, x, 11, z, z === 2 ? C.gold : x < 0 ? C.roof : C.red);
      for (const dx of [-2, 0, 2]) m.box(0.4, 5, 0.3, x + dx, 11, z + 5.2, C.light);
    }
    m.box(16, 11, 10, 0, 13, -23, C.light); m.windows(13, 16, -17.8);
    m.box(4, 7, 4, 3, 22, -25, C.dark);
  } else if (kind === "fleet") {
    m.box(15, 10, 12, 0, 13, -20, C.light); m.windows(12, 16, -13.8);
    for (const x of [-8, 8]) m.box(2, 5, 36, x, 10, 4, C.green);
    for (const z of [-4, 7, 18]) m.box(9, 4, 7, 0, 10, z, C.dark);
    m.box(13, 2, 13, 0, 8, 26, C.trim);
    m.cylinder(0.6, 15, -5, 25, -23, C.trim, 5);
  } else {
    m.box(13, 8, 22, 0, 12, -3, C.stone);
    m.box(11, 7, 10, 0, 19, 2, C.trim); m.windows(9, 21, 7.2);
    m.box(7, 7, 7, 0, 18, -11, C.dark);
    m.cylinder(0.8, 23, 0, 30, -3, C.trim, 6); m.box(12, 1.5, 2, 0, 37, -3, C.glass);
    for (const z of [21, -22]) {
      m.cylinder(4, 3, 0, 10, z, C.stone, 8);
      m.part(new THREE.CylinderGeometry(0.75, 0.75, 12, 5), C.trim, 0, 12, z + 5, Math.PI / 2);
    }
    for (const x of [-6, 6]) m.box(3, 4, 8, x, 11, -11, C.green);
  }
  return m.finish(kind === "trade" ? 0.00062 : 0.00072);
}
