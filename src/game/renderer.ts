import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { BUILDINGS, TERRAIN_INFO } from "./data";
import { TerrainKind, type AttackFront, type Building, type EncirclementStatus, type GameSummary, type Missile, type Nation, type NavalExpedition, type TradeShip, type Warship, type WorldData } from "./types";
import { cellToLonLat, lonLatToCell, neighbors } from "./world";
import type { RoomSimulation } from "./simulation";

const GLOBE_RADIUS = 3.2;

function surfaceVector(cell: number, world: WorldData, radius = GLOBE_RADIUS): THREE.Vector3 {
  const { lon, lat } = cellToLonLat(cell, world);
  const phi = (90 - lat) * Math.PI / 180;
  const theta = (lon + 180) * Math.PI / 180;
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  ).applyAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2);
}

function toDisplay(channel: number): number {
  return channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
}

function setPixel(data: Uint8ClampedArray, index: number, color: THREE.Color, alpha: number): void {
  data[index * 4] = Math.round(toDisplay(color.r) * 255);
  data[index * 4 + 1] = Math.round(toDisplay(color.g) * 255);
  data[index * 4 + 2] = Math.round(toDisplay(color.b) * 255);
  data[index * 4 + 3] = Math.round(alpha * 255);
}

function rasterHash(x: number, y: number, seed: number): number {
  let value = Math.imul(x + seed * 101, 374761393) ^ Math.imul(y + seed * 37, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function rasterNoise(x: number, y: number, scale: number, seed: number): number {
  const sx = x / scale;
  const sy = y / scale;
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const tx0 = sx - x0;
  const ty0 = sy - y0;
  const tx = tx0 * tx0 * (3 - 2 * tx0);
  const ty = ty0 * ty0 * (3 - 2 * ty0);
  const top = rasterHash(x0, y0, seed) * (1 - tx) + rasterHash(x0 + 1, y0, seed) * tx;
  const bottom = rasterHash(x0, y0 + 1, seed) * (1 - tx) + rasterHash(x0 + 1, y0 + 1, seed) * tx;
  return top * (1 - ty) + bottom * ty;
}

function missilePosition(missile: Missile, tick: number, world: WorldData): THREE.Vector3 {
  const start = surfaceVector(missile.sourceCell, world, 1).normalize();
  const end = surfaceVector(missile.targetCell, world, 1).normalize();
  const denominator = Math.max(1, missile.impactTick - missile.launchTick);
  const t = THREE.MathUtils.clamp((tick - missile.launchTick) / denominator, 0, 1);
  const dot = THREE.MathUtils.clamp(start.dot(end), -0.9999, 0.9999);
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);
  const point = sinOmega < 0.001
    ? start.clone().lerp(end, t).normalize()
    : start.clone().multiplyScalar(Math.sin((1 - t) * omega) / sinOmega).add(end.clone().multiplyScalar(Math.sin(t * omega) / sinOmega)).normalize();
  const altitude = GLOBE_RADIUS + Math.sin(Math.PI * t) * (missile.kind === "interceptor" ? 0.55 : 1.05);
  return point.multiplyScalar(altitude);
}

function routePosition(sourceCell: number, targetCell: number, progress: number, world: WorldData, radius: number): THREE.Vector3 {
  const start = surfaceVector(sourceCell, world, 1).normalize();
  const end = surfaceVector(targetCell, world, 1).normalize();
  const t = THREE.MathUtils.clamp(progress, 0, 1);
  const dot = THREE.MathUtils.clamp(start.dot(end), -0.9999, 0.9999);
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);
  return (sinOmega < 0.001
    ? start.clone().lerp(end, t).normalize()
    : start.clone().multiplyScalar(Math.sin((1 - t) * omega) / sinOmega).add(end.clone().multiplyScalar(Math.sin(t * omega) / sinOmega)).normalize()
  ).multiplyScalar(radius);
}

export class GlobeRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private readonly scene = new THREE.Scene();
  private readonly globe: THREE.Mesh;
  private readonly terrainTexture: THREE.CanvasTexture;
  private readonly elevationTexture: THREE.CanvasTexture;
  private readonly ownerTexture: THREE.CanvasTexture;
  private readonly ownerCanvas: HTMLCanvasElement;
  private readonly clouds: THREE.Mesh;
  private readonly buildingGroup = new THREE.Group();
  private readonly missileGroup = new THREE.Group();
  private readonly shipGroup = new THREE.Group();
  private readonly spawnMarker: THREE.Mesh;
  private readonly labelLayer: HTMLElement;
  private readonly labels = new Map<number, HTMLElement>();
  private readonly attackLabels = new Map<number, HTMLElement>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private pointerDown = new THREE.Vector2();
  private selectHandler: (cell: number) => void = () => undefined;
  private commandHandler: (cell: number, clientX: number, clientY: number) => void = () => undefined;
  private lastStructureSignature = "";
  private lastMissileSignature = "";
  private lastShipSignature = "";
  private lastLabelSignature = "";
  private lastEntityTick = -1;
  private ownershipVisible = true;
  private ownershipTextureUploads = 0;

  constructor(private readonly host: HTMLElement, readonly world: WorldData, private readonly simulation: RoomSimulation) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(1.85, Math.max(1.5, window.devicePixelRatio)));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.42;
    this.renderer.setClearColor(0x030b14, 1);
    this.renderer.domElement.id = "game-canvas";
    this.host.appendChild(this.renderer.domElement);

    this.labelLayer = document.createElement("div");
    this.labelLayer.className = "label-layer";
    this.host.appendChild(this.labelLayer);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.025, 100);
    this.camera.position.set(0, 0.42, 7.75);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.055;
    this.controls.minDistance = 3.38;
    this.controls.maxDistance = 16;
    this.controls.rotateSpeed = 0.42;
    this.controls.zoomSpeed = 0.8;

    this.terrainTexture = this.createTerrainTexture();
    this.elevationTexture = this.createElevationTexture();
    this.ownerCanvas = document.createElement("canvas");
    this.ownerCanvas.width = world.width;
    this.ownerCanvas.height = world.height;
    this.ownerTexture = new THREE.CanvasTexture(this.ownerCanvas);
    this.ownerTexture.colorSpace = THREE.SRGBColorSpace;
    this.ownerTexture.wrapS = THREE.RepeatWrapping;
    this.ownerTexture.minFilter = THREE.NearestFilter;
    this.ownerTexture.magFilter = THREE.NearestFilter;

    const material = new THREE.ShaderMaterial({
      uniforms: {
        terrainMap: { value: this.terrainTexture },
        elevationMap: { value: this.elevationTexture },
        ownerMap: { value: this.ownerTexture },
        time: { value: 0 },
        showOwnership: { value: 1 },
        ownerTexel: { value: new THREE.Vector2(1 / world.width, 1 / world.height) },
        terrainTexel: { value: new THREE.Vector2(1 / (world.visualWidth ?? world.width), 1 / (world.visualHeight ?? world.height)) },
      },
      vertexShader: `
        uniform sampler2D elevationMap;
        varying vec2 vUv;
        varying vec3 vNormalW;
        varying vec3 vPositionW;
        varying float vElevation;
        void main() {
          vUv = uv;
          vElevation = texture2D(elevationMap, uv).r;
          vNormalW = normalize(normalMatrix * normal);
          float relief = pow(max(0.0, vElevation), 1.42);
          // Roughly twenty times real-world relief: unmistakable at close zoom
          // without turning long ranges such as the Andes into vertical walls.
          vec3 displaced = position * (1.0 + relief * 0.028);
          vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
          vPositionW = worldPos.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform sampler2D terrainMap;
        uniform sampler2D elevationMap;
        uniform sampler2D ownerMap;
        uniform float time;
        uniform float showOwnership;
        uniform vec2 ownerTexel;
        uniform vec2 terrainTexel;
        varying vec2 vUv;
        varying vec3 vNormalW;
        varying vec3 vPositionW;
        varying float vElevation;

        float ownerDelta(vec4 a, vec4 b) {
          return step(0.10, distance(a.rgb, b.rgb) + abs(a.a - b.a));
        }

        void main() {
          vec4 terrain = texture2D(terrainMap, vUv);
          vec4 own = texture2D(ownerMap, vUv);
          float landMask = step(0.004, vElevation);
          vec3 color = terrain.rgb;
          color = mix(color, sqrt(max(color, vec3(0.0))), mix(0.08, 0.3, landMask));
          if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.92) {
            float gray = dot(color, vec3(0.299, 0.587, 0.114));
            float pulse = 0.88 + 0.055 * sin(time * 1.7 + vUv.x * 42.0);
            color = mix(color, vec3(gray * pulse), 0.72);
          } else if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.82) {
            float stripe = step(0.5, fract((vUv.x + vUv.y) * 160.0));
            color = mix(color, vec3(0.9, 0.16, 0.045), 0.48 + stripe * 0.16);
          } else if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.70) {
            color = mix(color, own.rgb, 0.45);
          } else if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.02) {
            color = mix(color, own.rgb, own.a > 0.57 ? 0.38 : 0.3);
          }

          vec4 left = texture2D(ownerMap, vUv - vec2(ownerTexel.x * 0.55, 0.0));
          vec4 right = texture2D(ownerMap, vUv + vec2(ownerTexel.x * 0.55, 0.0));
          vec4 up = texture2D(ownerMap, vUv + vec2(0.0, ownerTexel.y * 0.55));
          vec4 down = texture2D(ownerMap, vUv - vec2(0.0, ownerTexel.y * 0.55));
          float edge = max(max(ownerDelta(own, left), ownerDelta(own, right)), max(ownerDelta(own, up), ownerDelta(own, down)));
          if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.02) {
            vec3 borderColor = own.a > 0.92 ? vec3(0.25, 0.22, 0.16) : own.a > 0.60 && own.a < 0.70 ? mix(own.rgb, vec3(1.0), 0.5) : vec3(0.95);
            color = mix(color, borderColor, edge * (own.a > 0.60 && own.a < 0.70 ? 0.4 : 0.28));
          }

          vec3 lightDir = normalize(vec3(-0.5, 0.7, 0.9));
          vec3 viewDir = normalize(cameraPosition - vPositionW);
          float eLeft = texture2D(elevationMap, vUv - vec2(terrainTexel.x, 0.0)).r;
          float eRight = texture2D(elevationMap, vUv + vec2(terrainTexel.x, 0.0)).r;
          float eUp = texture2D(elevationMap, vUv + vec2(0.0, terrainTexel.y)).r;
          float eDown = texture2D(elevationMap, vUv - vec2(0.0, terrainTexel.y)).r;
          float waveA = sin(vUv.x * 260.0 + vUv.y * 95.0 + time * 0.78);
          float waveB = sin(vUv.x * 173.0 - vUv.y * 151.0 - time * 0.52);
          float waveC = sin(vUv.x * 91.0 + vUv.y * 207.0 + time * 0.31);
          float waves = (waveA + waveB + waveC) / 3.0;
          color *= 1.0 + (1.0 - landMask) * waves * 0.045;
          float relief = clamp(0.92 + (eLeft - eRight) * 8.2 + (eDown - eUp) * 6.4, 0.54, 1.38);
          float diffuse = 0.82 + max(0.0, dot(vNormalW, lightDir)) * 0.24 + max(0.0, dot(vNormalW, viewDir)) * 0.3;
          float specular = (1.0 - landMask) * pow(max(0.0, dot(reflect(-lightDir, vNormalW), viewDir)), 54.0) * (0.22 + max(0.0, waves) * 0.09);
          float rim = pow(1.0 - max(0.0, dot(normalize(vNormalW), viewDir)), 2.2);
          color *= diffuse;
          color *= mix(1.0, relief, landMask);
          color += (1.0 - landMask) * vec3(0.002, 0.007, 0.014);
          color += vec3(0.42, 0.68, 0.82) * specular;
          color += vec3(0.06, 0.16, 0.24) * rim;
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });
    this.globe = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_RADIUS, 512, 256), material);
    this.globe.rotation.y = -Math.PI / 2;
    this.scene.add(this.globe);

    this.scene.add(new THREE.HemisphereLight(0xc8eaff, 0x10202a, 1.45));
    const sun = new THREE.DirectionalLight(0xfff1d2, 2.1);
    sun.position.set(-6, 8, 9);
    this.scene.add(sun);

    const atmosphere = new THREE.Mesh(
      new THREE.SphereGeometry(GLOBE_RADIUS * 1.025, 96, 48),
      new THREE.ShaderMaterial({
        transparent: true,
        side: THREE.BackSide,
        depthWrite: false,
        vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vN=normalize(normalMatrix*normal); vec4 mv=modelViewMatrix*vec4(position,1.); vV=normalize(-mv.xyz); gl_Position=projectionMatrix*mv; }`,
        fragmentShader: `varying vec3 vN; varying vec3 vV; void main(){ float i=pow(0.72-dot(vN,vV),2.4); gl_FragColor=vec4(0.15,0.58,1.0,i*0.55); }`,
      }),
    );
    this.clouds = new THREE.Mesh(
      new THREE.SphereGeometry(GLOBE_RADIUS * 1.011, 192, 96),
      new THREE.MeshBasicMaterial({
        map: this.createCloudTexture(),
        transparent: true,
        opacity: 0.09,
        depthWrite: false,
        blending: THREE.NormalBlending,
      }),
    );
    this.clouds.rotation.y = -Math.PI / 2;
    this.spawnMarker = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.19, 8), new THREE.MeshBasicMaterial({ color: 0x76fff4, transparent: true, opacity: 0.9 }));
    this.scene.add(atmosphere, this.clouds, this.buildingGroup, this.missileGroup, this.shipGroup, this.spawnMarker);
    this.addStars();

    this.renderer.domElement.addEventListener("pointerdown", (event) => this.pointerDown.set(event.clientX, event.clientY));
    this.renderer.domElement.addEventListener("pointerup", (event) => {
      if (event.button !== 0) return;
      if (this.pointerDown.distanceTo(new THREE.Vector2(event.clientX, event.clientY)) > 6) return;
      const cell = this.cellAtPointer(event.clientX, event.clientY);
      if (cell >= 0) this.selectHandler(cell);
    });
    this.renderer.domElement.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      if (this.pointerDown.distanceTo(new THREE.Vector2(event.clientX, event.clientY)) > 6) return;
      const cell = this.cellAtPointer(event.clientX, event.clientY);
      if (cell >= 0) this.commandHandler(cell, event.clientX, event.clientY);
    });
    window.addEventListener("resize", () => this.resize());
    this.resize();
  }

  onSelect(handler: (cell: number) => void): void {
    this.selectHandler = handler;
  }

  onCommand(handler: (cell: number, clientX: number, clientY: number) => void): void {
    this.commandHandler = handler;
  }

  private cellAtPointer(clientX: number, clientY: number): number {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = this.raycaster.intersectObject(this.globe)[0];
    if (!hit?.uv) return -1;
    return lonLatToCell(hit.uv.x * 360 - 180, hit.uv.y * 180 - 90, this.world);
  }

  private createCloudTexture(): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 768;
    canvas.height = 384;
    const ctx = canvas.getContext("2d")!;
    const image = ctx.createImageData(canvas.width, canvas.height);
    for (let y = 0; y < canvas.height; y += 1) {
      const latitude = Math.abs(y / canvas.height - 0.5) * 2;
      for (let x = 0; x < canvas.width; x += 1) {
        const index = y * canvas.width + x;
        const broad = Math.sin(x * 0.038 + Math.sin(y * 0.041) * 2.2)
          + Math.sin(x * 0.017 - y * 0.029)
          + Math.sin(x * 0.083 + y * 0.047) * 0.45;
        const density = THREE.MathUtils.smoothstep(broad / 2.45 - latitude * 0.3, 0.12, 0.62);
        image.data[index * 4] = 224;
        image.data[index * 4 + 1] = 238;
        image.data[index * 4 + 2] = 244;
        image.data[index * 4 + 3] = Math.round(density * 150);
      }
    }
    ctx.putImageData(image, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    return texture;
  }

  private createTerrainTexture(): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    const terrain = this.world.visualTerrain ?? this.world.terrain;
    const elevation = this.world.visualElevation ?? this.world.elevation;
    canvas.width = this.world.visualWidth ?? this.world.width;
    canvas.height = this.world.visualHeight ?? this.world.height;
    const ctx = canvas.getContext("2d")!;
    const image = ctx.createImageData(canvas.width, canvas.height);
    for (let index = 0; index < terrain.length; index += 1) {
      const kind = terrain[index] as TerrainKind;
      const height = elevation[index] / 255;
      const x = index % canvas.width;
      const y = Math.floor(index / canvas.width);
      const latitude = Math.abs(y / canvas.height - 0.5) * 2;
      const broad = rasterNoise(x, y, 155, 43) * 0.6 + rasterNoise(x, y, 430, 71) * 0.4;
      const detail = rasterNoise(x, y, 38, 113) * 0.55 + rasterNoise(x, y, 92, 151) * 0.45;
      let red: number;
      let green: number;
      let blue: number;
      if (kind === TerrainKind.Ocean) {
        const oceanTone = 0.82 + broad * 0.16 - latitude * 0.035;
        red = 5 * oceanTone;
        green = 42 * oceanTone;
        blue = 70 * oceanTone;
      } else if (kind === TerrainKind.Desert) {
        const warm = 0.84 + broad * 0.2 + detail * 0.08;
        red = 212 * warm;
        green = 178 * warm;
        blue = 96 * warm;
      } else if (kind === TerrainKind.Mountain) {
        const left = elevation[y * canvas.width + ((x - 1 + canvas.width) % canvas.width)] / 255;
        const right = elevation[y * canvas.width + ((x + 1) % canvas.width)] / 255;
        const up = elevation[Math.max(0, y - 1) * canvas.width + x] / 255;
        const down = elevation[Math.min(canvas.height - 1, y + 1) * canvas.width + x] / 255;
        const slopeLight = THREE.MathUtils.clamp(0.82 + (left - right) * 10 + (down - up) * 7, 0.55, 1.28);
        const rock = THREE.MathUtils.smoothstep(height, 0.38, 0.9);
        red = (82 + rock * 23 + detail * 10) * slopeLight;
        green = (80 + rock * 16 + detail * 8) * slopeLight;
        blue = (70 + rock * 12 + detail * 7) * slopeLight;
      } else if (kind === TerrainKind.Snow) {
        const iceShade = 0.88 + broad * 0.1 + detail * 0.035;
        red = 226 * iceShade;
        green = 238 * iceShade;
        blue = 242 * iceShade;
      } else {
        // Grassland is the only ordinary-land category, but broad moisture,
        // latitude, and relief variation create a satellite-like mix of deep
        // green, olive, and dry highland tones without inventing extra biomes.
        const moisture = THREE.MathUtils.clamp(broad * 0.72 + detail * 0.28 - latitude * 0.13, 0, 1);
        const upland = THREE.MathUtils.smoothstep(height, 0.12, 0.38);
        red = 70 + (1 - moisture) * 40 + upland * 20;
        green = 112 + moisture * 55 - upland * 22;
        blue = 53 + moisture * 19 + upland * 13;
      }
      const landLight = kind === TerrainKind.Ocean ? 1 : 0.94 + height * 0.12;
      image.data[index * 4] = Math.round(THREE.MathUtils.clamp(red * landLight, 0, 255));
      image.data[index * 4 + 1] = Math.round(THREE.MathUtils.clamp(green * landLight, 0, 255));
      image.data[index * 4 + 2] = Math.round(THREE.MathUtils.clamp(blue * landLight, 0, 255));
      image.data[index * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.NearestFilter;
    texture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    return texture;
  }

  private createElevationTexture(): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    const elevation = this.world.visualElevation ?? this.world.elevation;
    canvas.width = this.world.visualWidth ?? this.world.width;
    canvas.height = this.world.visualHeight ?? this.world.height;
    const ctx = canvas.getContext("2d")!;
    const image = ctx.createImageData(canvas.width, canvas.height);
    for (let index = 0; index < elevation.length; index += 1) {
      const value = elevation[index];
      image.data[index * 4] = value;
      image.data[index * 4 + 1] = value;
      image.data[index * 4 + 2] = value;
      image.data[index * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    return texture;
  }

  private addStars(): void {
    const positions: number[] = [];
    for (let i = 0; i < 1400; i += 1) {
      const radius = 30 + (i % 17);
      const theta = ((i * 137.508) % 360) * Math.PI / 180;
      const z = ((i * 73) % 200) / 100 - 1;
      const r = Math.sqrt(1 - z * z);
      positions.push(radius * r * Math.cos(theta), radius * z, radius * r * Math.sin(theta));
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    this.scene.add(new THREE.Points(geometry, new THREE.PointsMaterial({ color: 0xaac9df, size: 0.035, transparent: true, opacity: 0.68, sizeAttenuation: true })));
  }

  updateTextures(nations: Nation[], encirclements: EncirclementStatus[]): void {
    const ctx = this.ownerCanvas.getContext("2d")!;
    const image = ctx.createImageData(this.world.width, this.world.height);
    const active = new Map<number, "candidate" | "active">();
    for (const status of encirclements) for (const cell of status.cells) active.set(cell, status.state);
    const colorCache = new Map<number, THREE.Color>();
    for (const nation of nations) colorCache.set(nation.id, new THREE.Color(nation.color));
    for (let cell = 0; cell < this.simulation.owner.length; cell += 1) {
      if (this.simulation.falloutUntil[cell] > this.simulation.tick) {
        setPixel(image.data, cell, new THREE.Color("#e33018"), 0.86);
        continue;
      }
      const owner = this.simulation.owner[cell];
      if (owner <= 0) continue;
      const nation = nations[owner - 1];
      if (!nation) continue;
      const state = active.get(cell);
      if (state === "active") setPixel(image.data, cell, new THREE.Color("#ff2d1e"), 0.88);
      else if (state === "candidate") setPixel(image.data, cell, new THREE.Color("#ffab24"), 0.77);
      else if (nation.kind === "tribe") setPixel(image.data, cell, new THREE.Color("#777168"), 0.96);
      else setPixel(image.data, cell, colorCache.get(owner)!, owner === this.simulation.playerId ? 0.62 : 0.46);
    }
    ctx.putImageData(image, 0, 0);
    this.ownerTexture.needsUpdate = true;
    this.ownershipTextureUploads += 1;
  }

  private updateBuildings(buildings: Building[]): void {
    const signature = buildings.map((building) => `${building.id}:${building.owner}:${building.state}:${Math.floor(building.progress / 10)}:${building.integrity}`).join("|");
    if (signature === this.lastStructureSignature) return;
    this.lastStructureSignature = signature;
    this.buildingGroup.clear();
    for (const building of buildings) {
      if (building.integrity <= 0 && !building.wonder) continue;
      const definition = BUILDINGS[building.type];
      const normal = surfaceVector(building.cell, this.world, 1).normalize();
      const progress = building.state === "constructing" || building.state === "repairing" ? Math.max(0.08, building.progress / Math.max(1, building.buildTicks)) : 1;
      const color = building.state === "damaged" ? 0x5b5e63 : building.type === "capital" ? 0xffd56a : building.wonder ? 0xf6ca58 : building.type === "silo" ? 0xe86c4c : building.type === "sam" ? 0x73d5bf : 0xe9eef2;
      const geometry = building.type === "capital"
        ? new THREE.CylinderGeometry(0.019, 0.037, 0.064, 8)
        : building.type === "silo"
        ? new THREE.ConeGeometry(0.016, 0.068, 8)
        : building.type === "sam"
          ? new THREE.CylinderGeometry(0.009, 0.024, 0.043, 8)
          : building.wonder
            ? new THREE.OctahedronGeometry(0.039)
            : new THREE.BoxGeometry(0.033, 0.033, 0.033);
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: building.type === "silo" || building.type === "sam" ? 0.42 : 0.1, transparent: progress < 1, opacity: 0.45 + progress * 0.55, wireframe: progress < 0.35 }));
      mesh.position.copy(normal.clone().multiplyScalar(GLOBE_RADIUS + 0.027));
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
      mesh.scale.setScalar(0.35 + progress * 0.65);
      this.buildingGroup.add(mesh);
    }
  }

  private updateMissiles(missiles: Missile[]): void {
    const signature = missiles.map((missile) => `${missile.id}:${missile.launchTick}:${missile.impactTick}:${missile.resolved}`).join("|") + `:${Math.floor(this.simulation.tick / 2)}`;
    if (signature === this.lastMissileSignature) return;
    this.lastMissileSignature = signature;
    this.missileGroup.clear();
    for (const missile of missiles) {
      const start = surfaceVector(missile.sourceCell, this.world, GLOBE_RADIUS + 0.04);
      if (this.simulation.tick < missile.launchTick) {
        const armed = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), new THREE.MeshBasicMaterial({ color: 0xff9e3d }));
        armed.position.copy(start);
        this.missileGroup.add(armed);
        continue;
      }
      const points: THREE.Vector3[] = [];
      const temporary = { ...missile };
      for (let i = 0; i <= 32; i += 1) {
        temporary.launchTick = 0;
        temporary.impactTick = 32;
        points.push(missilePosition(temporary, i, this.world));
      }
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineBasicMaterial({ color: missile.kind === "interceptor" ? 0x69e7ff : 0xff8b42, transparent: true, opacity: 0.56 }),
      );
      this.missileGroup.add(line);
      const projectile = new THREE.Mesh(
        new THREE.SphereGeometry(missile.kind === "interceptor" ? 0.025 : 0.038, 8, 8),
        new THREE.MeshBasicMaterial({ color: missile.kind === "interceptor" ? 0xa9f5ff : 0xffe0a1 }),
      );
      projectile.position.copy(missilePosition(missile, this.simulation.tick, this.world));
      this.missileGroup.add(projectile);
    }
  }

  private updateShips(expeditions: NavalExpedition[], tradeShips: TradeShip[], warships: Warship[]): void {
    const signature = [
      ...expeditions.map((expedition) => `f${expedition.id}:${expedition.launchTick}:${expedition.arrivalTick}:${expedition.retreating}`),
      ...tradeShips.map((ship) => `t${ship.id}:${ship.launchTick}:${ship.arrivalTick}`),
      ...warships.map((ship) => `w${ship.id}:${Math.round(ship.health)}:${ship.state}:${ship.targetId ?? 0}`),
    ].join("|") + `:${Math.floor(this.simulation.tick / 2)}`;
    if (signature === this.lastShipSignature) return;
    this.lastShipSignature = signature;
    this.shipGroup.clear();
    for (const expedition of expeditions) {
      const denominator = Math.max(1, expedition.arrivalTick - expedition.launchTick);
      const outboundProgress = THREE.MathUtils.clamp((this.simulation.tick - expedition.launchTick) / denominator, 0, 1);
      const returnProgress = expedition.retreating
        ? THREE.MathUtils.clamp((this.simulation.tick - expedition.retreatStartTick) / Math.max(1, expedition.retreatArrivalTick - expedition.retreatStartTick), 0, 1)
        : 0;
      const progress = expedition.retreating ? expedition.retreatStartProgress * (1 - returnProgress) : outboundProgress;
      const route: THREE.Vector3[] = [];
      for (let step = 0; step <= 36; step += 1) route.push(routePosition(expedition.sourceCell, expedition.targetCell, step / 36, this.world, GLOBE_RADIUS + 0.022));
      this.shipGroup.add(new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(route),
        new THREE.LineBasicMaterial({ color: 0x7ce8eb, transparent: true, opacity: 0.32, depthWrite: false }),
      ));
      for (let vessel = -1; vessel <= 1; vessel += 1) {
        const vesselProgress = THREE.MathUtils.clamp(progress + vessel * 0.025, 0, 1);
        const position = routePosition(expedition.sourceCell, expedition.targetCell, vesselProgress, this.world, GLOBE_RADIUS + 0.038);
        const normal = position.clone().normalize();
        const ship = new THREE.Mesh(
          new THREE.BoxGeometry(0.032, 0.013, 0.065),
          new THREE.MeshStandardMaterial({ color: vessel === 0 ? 0xf1d18a : 0xb5d8dc, roughness: 0.48, metalness: 0.18 }),
        );
        ship.position.copy(position);
        ship.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
        this.shipGroup.add(ship);
      }
    }
    for (const trade of tradeShips) {
      const progress = THREE.MathUtils.clamp((this.simulation.tick - trade.launchTick) / Math.max(1, trade.arrivalTick - trade.launchTick), 0, 1);
      const position = routePosition(trade.sourceCell, trade.targetCell, progress, this.world, GLOBE_RADIUS + 0.031);
      const normal = position.clone().normalize();
      const ship = new THREE.Mesh(
        new THREE.BoxGeometry(0.021, 0.009, 0.047),
        new THREE.MeshStandardMaterial({ color: 0xd2b879, roughness: 0.58, metalness: 0.12 }),
      );
      ship.position.copy(position);
      ship.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
      this.shipGroup.add(ship);
    }
    for (const warship of warships) {
      const seaCell = neighbors(warship.cell, this.world).find((cell) => this.world.terrain[cell] === TerrainKind.Ocean);
      const base = seaCell === undefined
        ? surfaceVector(warship.cell, this.world, GLOBE_RADIUS + 0.036)
        : routePosition(warship.cell, seaCell, 0.72, this.world, GLOBE_RADIUS + 0.036);
      const normal = base.clone().normalize();
      const tangent = new THREE.Vector3(-normal.z, 0, normal.x).normalize();
      const patrolOffset = Math.sin(this.simulation.tick * 0.035 + warship.id) * 0.065;
      const position = base.add(tangent.multiplyScalar(patrolOffset));
      const ship = new THREE.Mesh(
        new THREE.BoxGeometry(0.042, 0.014, 0.085),
        new THREE.MeshStandardMaterial({ color: warship.state === "repairing" ? 0x7b858b : 0x8eaeb9, roughness: 0.4, metalness: 0.52 }),
      );
      ship.position.copy(position);
      ship.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
      this.shipGroup.add(ship);
      if (warship.state === "engaging") {
        const pulse = new THREE.Mesh(new THREE.SphereGeometry(0.016, 6, 6), new THREE.MeshBasicMaterial({ color: 0xffb45a }));
        pulse.position.copy(position.clone().multiplyScalar(1.004));
        this.shipGroup.add(pulse);
      }
    }
  }

  private updateLabels(nations: Nation[]): void {
    const visibleNations = nations.filter((nation) => nation.alive && nation.capital >= 0 && (nation.kind !== "tribe" || nation.id === this.simulation.selectedNation));
    const signature = visibleNations.map((nation) => `${nation.id}:${nation.name}:${nation.land}:${nation.era}`).join("|");
    if (signature !== this.lastLabelSignature) {
      this.lastLabelSignature = signature;
      for (const nation of visibleNations) {
        let label = this.labels.get(nation.id);
        if (!label) {
          label = document.createElement("div");
          label.className = `nation-label ${nation.kind}`;
          this.labelLayer.appendChild(label);
          this.labels.set(nation.id, label);
        }
        label.innerHTML = `<span class="label-emblem">${nation.emblem}</span><span>${nation.name}</span>`;
      }
      for (const [id, label] of this.labels) if (!visibleNations.some((nation) => nation.id === id)) {
        label.remove();
        this.labels.delete(id);
      }
    }
    for (const nation of visibleNations) {
      const label = this.labels.get(nation.id)!;
      const position = surfaceVector(nation.capital, this.world, GLOBE_RADIUS + 0.07);
      const cameraDirection = this.camera.position.clone().normalize();
      const facing = position.clone().normalize().dot(cameraDirection);
      const projected = position.clone().project(this.camera);
      const x = (projected.x * 0.5 + 0.5) * this.host.clientWidth;
      const y = (-projected.y * 0.5 + 0.5) * this.host.clientHeight;
      label.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
      label.style.display = facing > 0.05 && projected.z < 1 ? "flex" : "none";
      label.style.setProperty("--nation-color", nation.color);
    }
  }

  private updateAttackLabels(attacks: AttackFront[], nations: Nation[]): void {
    const visible = attacks.filter((attack) => attack.attacker === this.simulation.playerId || attack.defender === this.simulation.playerId);
    for (const attack of visible) {
      let label = this.attackLabels.get(attack.id);
      if (!label) {
        label = document.createElement("div");
        label.className = "attack-troop-label";
        this.labelLayer.appendChild(label);
        this.attackLabels.set(attack.id, label);
      }
      const incoming = attack.defender === this.simulation.playerId;
      label.classList.toggle("incoming", incoming);
      const attacker = nations[attack.attacker - 1];
      label.textContent = `${incoming ? "▼" : "▲"} ${Math.max(0, Math.round(attack.troops)).toLocaleString()}`;
      label.title = `${attacker?.name ?? "Nation"} committed population`;
      const point = this.screenPositionForCell(attack.frontCell);
      label.style.transform = `translate(-50%, -50%) translate(${point.x}px, ${point.y}px)`;
      label.style.display = point.visible ? "block" : "none";
    }
    for (const [id, label] of this.attackLabels) if (!visible.some((attack) => attack.id === id)) {
      label.remove();
      this.attackLabels.delete(id);
    }
  }

  resize(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  render(timeSeconds: number, summary: GameSummary): void {
    this.controls.update();
    (this.globe.material as THREE.ShaderMaterial).uniforms.time.value = timeSeconds;
    this.clouds.rotation.y = -Math.PI / 2 + timeSeconds * 0.0016;
    this.updateSpawnMarker(summary.mode === "spawn" ? this.simulation.reservedCell : -1, timeSeconds);
    if (this.lastEntityTick !== summary.tick) {
      this.lastEntityTick = summary.tick;
      this.updateBuildings(summary.buildings);
      this.updateMissiles(summary.missiles);
      this.updateShips(summary.navalExpeditions, summary.tradeShips, summary.warships);
    }
    this.updateLabels(summary.nations);
    this.updateAttackLabels(summary.attacks, summary.nations);
    this.renderer.render(this.scene, this.camera);
  }

  performanceProfile(): { pixelRatio: number; ownershipTextureUploads: number; globeSegments: string } {
    return {
      pixelRatio: this.renderer.getPixelRatio(),
      ownershipTextureUploads: this.ownershipTextureUploads,
      globeSegments: "512x256",
    };
  }

  private updateSpawnMarker(spawnCell: number, timeSeconds: number): void {
    this.spawnMarker.visible = spawnCell >= 0;
    if (spawnCell >= 0) {
      const normal = surfaceVector(spawnCell, this.world, 1).normalize();
      this.spawnMarker.position.copy(normal.clone().multiplyScalar(GLOBE_RADIUS + 0.12 + Math.sin(timeSeconds * 2.8) * 0.025));
      this.spawnMarker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
    }
  }

  focusCell(cell: number, distance?: number): void {
    const normal = surfaceVector(cell, this.world, 1).normalize();
    const targetDistance = distance ?? this.camera.position.length();
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(normal.multiplyScalar(targetDistance));
    this.camera.lookAt(0, 0, 0);
    this.controls.update();
  }

  setOwnershipVisible(visible: boolean): void {
    this.ownershipVisible = visible;
    (this.globe.material as THREE.ShaderMaterial).uniforms.showOwnership.value = visible ? 1 : 0;
  }

  toggleOwnership(): boolean {
    this.setOwnershipVisible(!this.ownershipVisible);
    return this.ownershipVisible;
  }

  isOwnershipVisible(): boolean {
    return this.ownershipVisible;
  }

  screenPositionForCell(cell: number): { x: number; y: number; visible: boolean } {
    const position = surfaceVector(cell, this.world, GLOBE_RADIUS + 0.05);
    const facing = position.clone().normalize().dot(this.camera.position.clone().normalize());
    const projected = position.project(this.camera);
    return {
      x: (projected.x * 0.5 + 0.5) * this.host.clientWidth,
      y: (-projected.y * 0.5 + 0.5) * this.host.clientHeight,
      visible: facing > 0.04 && projected.z < 1,
    };
  }
}
