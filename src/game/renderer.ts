import * as THREE from "three";
import { PointerIntent } from "./pointer-intent";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { KTX2Loader } from "three/addons/loaders/KTX2Loader.js";
import { TERRAIN_INFO } from "./data";
import { TerrainKind, type AttackFront, type Building, type BuildingType, type EncirclementStatus, type GameSummary, type Missile, type MissileKind, type Nation, type NavalExpedition, type TradeShip, type Warship, type WorldData } from "./types";
import { cellToLonLat, lonLatToCell, neighbors } from "./world";
import type { RoomSimulation } from "./simulation";
import { buildingModel, shipModel } from "./models";
import { mutualBattleZones } from "./combat-visuals";

const GLOBE_RADIUS = 3.2;
const MAX_BUILDING_INSTANCES = 1024;
const MAX_SHIP_INSTANCES = 1024;
const MAX_MISSILE_INSTANCES = 256;
const MAX_ROUTE_SEGMENTS = 8192;
const MAX_STRATEGIC_RANGE_SEGMENTS = 8192;
const LABEL_UPDATE_SECONDS = 0.1;
// One bounded regional export replaces magnified planet-wide pixels only at
// maximum zoom. Fourteen degrees covers the closest camera footprint with a
// feathered margin while retaining substantially more than one source pixel
// per rendered pixel on ordinary laptop displays.
const CLOSE_DETAIL_DEGREES = 14;
const CLOSE_DETAIL_SIZE = 2048;
const UP_VECTOR = new THREE.Vector3(0, 1, 0);
const ROTATION_AXIS = new THREE.Vector3(0, 1, 0);

type BuildingShape = BuildingType;
type BuildingStyle = "complete" | "progress" | "damaged";
type MissileVisual = MissileKind | "airburst";

function surfaceVector(cell: number, world: WorldData, radius = GLOBE_RADIUS): THREE.Vector3 {
  const { lon, lat } = cellToLonLat(cell, world);
  const phi = (90 - lat) * Math.PI / 180;
  const theta = (lon + 180) * Math.PI / 180;
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  ).applyAxisAngle(ROTATION_AXIS, -Math.PI / 2);
}

function toDisplay(channel: number): number {
  return channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055;
}

function encodedColor(color: THREE.Color, alpha: number): [number, number, number, number] {
  return [
    Math.round(toDisplay(color.r) * 255),
    Math.round(toDisplay(color.g) * 255),
    Math.round(toDisplay(color.b) * 255),
    Math.round(alpha * 255),
  ];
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

function missilePosition(missile: Missile, tick: number, world: WorldData, missiles?: Missile[]): THREE.Vector3 {
  const start = surfaceVector(missile.sourceCell, world, 1).normalize();
  const targetMissile = missile.kind === "interceptor" ? missiles?.find((candidate) => candidate.id === missile.targetMissile) : undefined;
  const contactPosition = targetMissile ? missilePosition(targetMissile, missile.impactTick, world) : undefined;
  const end = contactPosition?.clone().normalize() ?? surfaceVector(missile.targetCell, world, 1).normalize();
  const denominator = Math.max(1, missile.impactTick - missile.launchTick);
  const t = THREE.MathUtils.clamp((tick - missile.launchTick) / denominator, 0, 1);
  const dot = THREE.MathUtils.clamp(start.dot(end), -0.9999, 0.9999);
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);
  const point = sinOmega < 0.001
    ? start.clone().lerp(end, t).normalize()
    : start.clone().multiplyScalar(Math.sin((1 - t) * omega) / sinOmega).add(end.clone().multiplyScalar(Math.sin(t * omega) / sinOmega)).normalize();
  const contactAltitude = contactPosition?.length() ?? GLOBE_RADIUS;
  const altitude = GLOBE_RADIUS
    + Math.sin(Math.PI * t) * (missile.kind === "interceptor" ? 0.55 : 1.05)
    + (contactAltitude - GLOBE_RADIUS) * t;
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

function routePathPosition(routeCells: number[] | undefined, progress: number, world: WorldData, radius: number): THREE.Vector3 {
  if (!routeCells || routeCells.length < 2) return surfaceVector(routeCells?.[0] ?? 0, world, radius);
  const scaled = THREE.MathUtils.clamp(progress, 0, 1) * (routeCells.length - 1);
  const index = Math.min(routeCells.length - 2, Math.floor(scaled));
  return routePosition(routeCells[index], routeCells[index + 1], scaled - index, world, radius);
}

export class GlobeRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private readonly scene = new THREE.Scene();
  private readonly globe: THREE.Mesh;
  private readonly terrainTexture: THREE.DataTexture;
  private readonly terrainModeTexture: THREE.DataTexture;
  private readonly satelliteTexture: THREE.Texture;
  private highDetailTextureLoaded = false;
  private readonly closeDetailCanvas: HTMLCanvasElement;
  private readonly closeDetailTexture: THREE.CanvasTexture;
  private closeDetailKey = "";
  private closeDetailPendingKey = "";
  private closeDetailLoadedTiles = 0;
  private closeDetailFailed = false;
  private closeDetailRequestId = 0;
  private readonly closeDetailCache = new Map<string, HTMLImageElement>();
  private readonly ownerTexture: THREE.DataTexture;
  private readonly ownerPixels: Uint8Array;
  private readonly battleTexture: THREE.DataTexture;
  private readonly battlePixels: Uint8Array;
  private battleCells = new Set<number>();
  private lastBattleSignature = "";
  private mutualBattleCount = 0;
  private mutualFrontIds = new Set<number>();
  private readonly ownerTextureWidth: number;
  private readonly ownerTextureHeight: number;
  private readonly buildingGroup = new THREE.Group();
  private readonly buildingBatches = new Map<string, THREE.InstancedMesh>();
  private readonly missileGroup = new THREE.Group();
  private readonly missileBatches = new Map<MissileVisual, THREE.InstancedMesh>();
  private readonly missileRoutePositions = new Float32Array(MAX_ROUTE_SEGMENTS * 6);
  private readonly missileRoutes: THREE.LineSegments;
  private readonly shipGroup = new THREE.Group();
  private readonly shipBatches = new Map<"fleet" | "trade" | "warship" | "pulse", THREE.InstancedMesh>();
  private readonly shipRoutePositions = new Float32Array(MAX_ROUTE_SEGMENTS * 6);
  private readonly shipRoutes: THREE.LineSegments;
  private readonly strategicRangePositions = new Float32Array(MAX_STRATEGIC_RANGE_SEGMENTS * 6);
  private readonly strategicRanges: THREE.LineSegments;
  private readonly fortressRangePositions = new Float32Array(MAX_STRATEGIC_RANGE_SEGMENTS * 6);
  private readonly fortressRanges: THREE.LineSegments;
  private readonly strategicMarkers: THREE.InstancedMesh;
  private readonly buildingLevelBands: THREE.InstancedMesh;
  private readonly spawnMarker: THREE.Mesh;
  private readonly advanceMarkers: THREE.InstancedMesh;
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  private readonly labelLayer: HTMLElement;
  private readonly labels = new Map<number, HTMLElement>();
  private readonly attackLabels = new Map<number, HTMLElement>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pickSphere = new THREE.Sphere(new THREE.Vector3(), GLOBE_RADIUS);
  private readonly pickPoint = new THREE.Vector3();
  private readonly pointer = new THREE.Vector2();
  private readonly pointerIntent = new PointerIntent();
  private selectHandler: (cell: number, rawCell: number) => void = () => undefined;
  private commandHandler: (cell: number, clientX: number, clientY: number) => void = () => undefined;
  private entityHandler: (kind: "warship", id: number) => boolean = () => false;
  private lastStructureSignature = "";
  private lastMissileSignature = "";
  private lastShipSignature = "";
  private lastLabelSignature = "";
  private lastEntitySummary: GameSummary | null = null;
  private lastLabelUpdateSeconds = -Infinity;
  private ownershipVisible = true;
  private ownershipTextureUploads = 0;
  private readonly targetFps: number;
  private readonly performanceMode: boolean;
  private readonly globeSegments: string;
  private readonly transformMatrix = new THREE.Matrix4();
  private readonly transformScale = new THREE.Vector3();
  private readonly transformQuaternion = new THREE.Quaternion();
  private readonly transformPosition = new THREE.Vector3();
  private readonly surfaceNormal = new THREE.Vector3();

  constructor(private readonly host: HTMLElement, readonly world: WorldData, private readonly simulation: RoomSimulation) {
    const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    const hardwareThreads = navigator.hardwareConcurrency || 8;
    this.performanceMode = deviceMemory <= 8 || hardwareThreads <= 8;
    this.targetFps = this.performanceMode ? 24 : 30;
    // One adaptive globe mesh stays cheaper than terrain tiles, while the
    // denser tessellation prevents close strategic views from collapsing into
    // a handful of visibly faceted elevation plates.
    const globeWidthSegments = this.performanceMode ? 768 : 1024;
    const globeHeightSegments = globeWidthSegments / 2;
    this.globeSegments = `${globeWidthSegments}x${globeHeightSegments}`;
    document.documentElement.classList.toggle("performance-mode", this.performanceMode);
    this.renderer = new THREE.WebGLRenderer({ antialias: !this.performanceMode, powerPreference: "default" });
    this.renderer.shadowMap.enabled = false;
    // Render above CSS-pixel resolution even on 1× displays so coastlines,
    // borders, labels, and ownership shaders remain clean at close zoom.
    this.renderer.setPixelRatio(this.performanceMode ? 1.5 : Math.min(2, Math.max(1.75, window.devicePixelRatio || 1)));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.42;
    this.renderer.setClearColor(0x030b14, 1);
    this.renderer.domElement.id = "game-canvas";
    this.host.appendChild(this.renderer.domElement);

    this.labelLayer = document.createElement("div");
    this.labelLayer.className = "label-layer";
    this.host.appendChild(this.labelLayer);

    const imageryAttribution = document.createElement("a");
    imageryAttribution.className = "imagery-attribution";
    imageryAttribution.href = "https://goto.arcgisonline.com/maps/World_Imagery";
    imageryAttribution.target = "_blank";
    imageryAttribution.rel = "noreferrer";
    imageryAttribution.textContent = "Close imagery: Esri, Vantor, Earthstar Geographics, GIS User Community";
    this.host.appendChild(imageryAttribution);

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
    this.terrainModeTexture = this.createTerrainModeTexture();
    const satelliteReady = { value: 0 };
    this.satelliteTexture = new THREE.TextureLoader().load(
      `${import.meta.env.BASE_URL}assets/nasa-earth-strategic-8192.webp`,
      () => { satelliteReady.value = 1; },
    );
    this.satelliteTexture.colorSpace = THREE.SRGBColorSpace;
    this.satelliteTexture.wrapS = THREE.RepeatWrapping;
    this.satelliteTexture.minFilter = THREE.LinearMipmapLinearFilter;
    this.satelliteTexture.magFilter = THREE.LinearFilter;
    this.satelliteTexture.generateMipmaps = true;
    this.satelliteTexture.premultiplyAlpha = false;
    this.satelliteTexture.anisotropy = Math.min(this.performanceMode ? 8 : 16, this.renderer.capabilities.getMaxAnisotropy());
    const detailTexture = { value: this.satelliteTexture };
    const detailReady = { value: 0 };
    if (this.renderer.capabilities.maxTextureSize >= 16384) {
      const detailLoader = new KTX2Loader()
        .setTranscoderPath(`${import.meta.env.BASE_URL}assets/basis/`)
        .detectSupport(this.renderer);
      detailLoader.load(
        `${import.meta.env.BASE_URL}assets/nasa-earth-detail-16384.ktx2`,
        (texture) => {
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.wrapS = THREE.RepeatWrapping;
          texture.anisotropy = Math.min(this.performanceMode ? 8 : 16, this.renderer.capabilities.getMaxAnisotropy());
          detailTexture.value = texture;
          detailReady.value = 1;
          this.highDetailTextureLoaded = true;
          detailLoader.dispose();
        },
        undefined,
        () => detailLoader.dispose(),
      );
    }
    // A single camera-centered regional image is requested only at maximum
    // zoom. It supplies sharp, real source pixels across the whole visible
    // horizon while the 16K atlas remains the immediate/offline fallback.
    this.closeDetailCanvas = document.createElement("canvas");
    this.closeDetailCanvas.width = CLOSE_DETAIL_SIZE;
    this.closeDetailCanvas.height = CLOSE_DETAIL_SIZE;
    this.closeDetailTexture = new THREE.CanvasTexture(this.closeDetailCanvas);
    this.closeDetailTexture.colorSpace = THREE.SRGBColorSpace;
    this.closeDetailTexture.wrapS = THREE.ClampToEdgeWrapping;
    this.closeDetailTexture.wrapT = THREE.ClampToEdgeWrapping;
    // This is a screen-scale regional image. Mip selection on the curved
    // sphere over-blurred it at maximum zoom, so sample its source pixels
    // directly and reserve mipmaps for the planet-wide atlases.
    this.closeDetailTexture.minFilter = THREE.LinearFilter;
    this.closeDetailTexture.magFilter = THREE.LinearFilter;
    this.closeDetailTexture.generateMipmaps = false;
    this.closeDetailTexture.anisotropy = Math.min(this.performanceMode ? 8 : 16, this.renderer.capabilities.getMaxAnisotropy());
    this.ownerTextureWidth = world.width * 2;
    this.ownerTextureHeight = world.height * 2;
    this.ownerPixels = new Uint8Array(this.ownerTextureWidth * this.ownerTextureHeight * 4);
    this.ownerTexture = new THREE.DataTexture(this.ownerPixels, this.ownerTextureWidth, this.ownerTextureHeight, THREE.RGBAFormat, THREE.UnsignedByteType);
    this.ownerTexture.colorSpace = THREE.SRGBColorSpace;
    this.ownerTexture.flipY = true;
    this.ownerTexture.wrapS = THREE.RepeatWrapping;
    this.ownerTexture.minFilter = THREE.LinearFilter;
    this.ownerTexture.magFilter = THREE.LinearFilter;
    this.battlePixels = new Uint8Array(world.width * world.height * 4);
    this.battleTexture = new THREE.DataTexture(this.battlePixels, world.width, world.height, THREE.RGBAFormat);
    this.battleTexture.colorSpace = THREE.SRGBColorSpace;
    this.battleTexture.flipY = true;
    this.battleTexture.wrapS = THREE.RepeatWrapping;
    this.battleTexture.minFilter = THREE.LinearFilter;
    this.battleTexture.magFilter = THREE.LinearFilter;
    this.battleTexture.needsUpdate = true;

    const material = new THREE.ShaderMaterial({
      // The globe is a cartographic game surface, not a day/night model.
      // Keep it completely independent of scene lights and post-lighting tone
      // mapping so rotating the camera can never dim a hemisphere.
      lights: false,
      toneMapped: false,
      fog: false,
      uniforms: {
        terrainMap: { value: this.terrainTexture },
        terrainModeMap: { value: this.terrainModeTexture },
        satelliteMap: { value: this.satelliteTexture },
        detailMap: detailTexture,
        closeDetailMap: { value: this.closeDetailTexture },
        satelliteReady,
        detailReady,
        closeDetailReady: { value: 0 },
        closeDetailCenter: { value: new THREE.Vector2(0.5, 0.5) },
        closeDetailSpan: { value: new THREE.Vector2(CLOSE_DETAIL_DEGREES / 360, CLOSE_DETAIL_DEGREES / 180) },
        ownerMap: { value: this.ownerTexture },
        battleMap: { value: this.battleTexture },
        time: { value: 0 },
        cameraDistance: { value: this.camera.position.length() },
        showOwnership: { value: 1 },
        terrainMode: { value: 0 },
        ownerTexel: { value: new THREE.Vector2(1 / this.ownerTextureWidth, 1 / this.ownerTextureHeight) },
      },
      vertexShader: `
        uniform sampler2D terrainMap;
        varying vec2 vUv;
        varying float vElevation;
        varying vec3 vSurface;
        void main() {
          vUv = uv;
          vSurface = normalize(position);
          vElevation = texture2D(terrainMap, uv).a;
          float relief = pow(max(0.0, vElevation), 1.42);
          // Roughly twenty times real-world relief: unmistakable at close zoom
          // without turning long ranges such as the Andes into vertical walls.
          vec3 displaced = position * (1.0 + relief * 0.028);
          vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: `
        uniform sampler2D terrainMap;
        uniform sampler2D terrainModeMap;
        uniform sampler2D satelliteMap;
        uniform sampler2D detailMap;
        uniform sampler2D closeDetailMap;
        uniform sampler2D ownerMap;
        uniform sampler2D battleMap;
        uniform float satelliteReady;
        uniform float detailReady;
        uniform float closeDetailReady;
        uniform vec2 closeDetailCenter;
        uniform vec2 closeDetailSpan;
        uniform float time;
        uniform float cameraDistance;
        uniform float showOwnership;
        uniform float terrainMode;
        uniform vec2 ownerTexel;
        varying vec2 vUv;
        varying float vElevation;
        varying vec3 vSurface;

        float crystalHash(vec3 point) {
          point = fract(point * 0.1031);
          point += dot(point, point.yzx + 33.33);
          return fract((point.x + point.y) * point.z);
        }

        float crystalNoise(vec3 point) {
          vec3 cell = floor(point);
          vec3 amount = fract(point);
          amount = amount * amount * (3.0 - 2.0 * amount);
          float n000 = crystalHash(cell);
          float n100 = crystalHash(cell + vec3(1.0, 0.0, 0.0));
          float n010 = crystalHash(cell + vec3(0.0, 1.0, 0.0));
          float n110 = crystalHash(cell + vec3(1.0, 1.0, 0.0));
          float n001 = crystalHash(cell + vec3(0.0, 0.0, 1.0));
          float n101 = crystalHash(cell + vec3(1.0, 0.0, 1.0));
          float n011 = crystalHash(cell + vec3(0.0, 1.0, 1.0));
          float n111 = crystalHash(cell + vec3(1.0, 1.0, 1.0));
          float lower = mix(mix(n000, n100, amount.x), mix(n010, n110, amount.x), amount.y);
          float upper = mix(mix(n001, n101, amount.x), mix(n011, n111, amount.x), amount.y);
          return mix(lower, upper, amount.z) * 2.0 - 1.0;
        }

        vec3 crystalDetail(vec3 point) {
          mat3 rotateScale = mat3(
            0.00, 1.60, 1.28,
            -1.54, 0.68, -1.12,
            -1.34, -0.96, 1.15
          );
          vec3 firstPoint = point * 1750.0;
          float landform = crystalNoise(firstPoint);
          vec3 secondPoint = rotateScale * firstPoint + vec3(17.0, -31.0, 11.0);
          float strata = crystalNoise(secondPoint);
          vec3 thirdPoint = rotateScale * secondPoint + vec3(-47.0, 19.0, 53.0);
          float grain = crystalNoise(thirdPoint);
          return vec3(landform, strata, grain);
        }

        float ownerDelta(vec4 a, vec4 b) {
          return step(0.10, distance(a.rgb, b.rgb) + abs(a.a - b.a));
        }

        vec4 terrainClassWeights(float code) {
          float isLand = step(0.72, code);
          float open = isLand * (1.0 - step(1.45, code));
          float desert = step(1.45, code) * (1.0 - step(4.35, code));
          float mountain = step(4.35, code) * (1.0 - step(5.55, code));
          float snow = step(5.55, code);
          return vec4(open, desert, mountain, snow);
        }

        float streamedWaterEvidence(vec3 sampleColor) {
          float luminance = dot(sampleColor, vec3(0.299, 0.587, 0.114));
          float blueLead = sampleColor.b - max(sampleColor.r, sampleColor.g);
          float chromaticWater = smoothstep(0.0008, 0.006, blueLead);
          float blackOcean = (1.0 - smoothstep(0.004, 0.020, luminance))
            * smoothstep(-0.0002, 0.0018, blueLead);
          return max(chromaticWater, blackOcean);
        }

        void main() {
          vec4 terrain = texture2D(terrainMap, vUv);
          vec4 typedTerrain = texture2D(terrainModeMap, vUv);
          vec4 earth = texture2D(satelliteMap, vUv);
          vec4 own = vec4(0.0);
          float fallbackLand = step(0.004, vElevation);
          // Interpolate one-hot category weights rather than the numeric
          // alpha codes. This antialiases real category boundaries without
          // inventing Desert between Grassland and Mountain, and prevents an
          // atlas cell from becoming a large square at maximum zoom.
          vec2 atlasSize = vec2(8192.0, 4096.0);
          vec2 categoryCoord = vUv * atlasSize - 0.5;
          vec2 categoryBase = floor(categoryCoord);
          vec2 categoryAmount = fract(categoryCoord);
          vec2 categoryUv00 = (categoryBase + vec2(0.5, 0.5)) / atlasSize;
          vec2 categoryUv10 = (categoryBase + vec2(1.5, 0.5)) / atlasSize;
          vec2 categoryUv01 = (categoryBase + vec2(0.5, 1.5)) / atlasSize;
          vec2 categoryUv11 = (categoryBase + vec2(1.5, 1.5)) / atlasSize;
          vec4 category00 = terrainClassWeights(texture2D(satelliteMap, categoryUv00).a * 6.0);
          vec4 category10 = terrainClassWeights(texture2D(satelliteMap, categoryUv10).a * 6.0);
          vec4 category01 = terrainClassWeights(texture2D(satelliteMap, categoryUv01).a * 6.0);
          vec4 category11 = terrainClassWeights(texture2D(satelliteMap, categoryUv11).a * 6.0);
          vec4 satelliteCategoryWeights = mix(
            mix(category00, category10, categoryAmount.x),
            mix(category01, category11, categoryAmount.x),
            categoryAmount.y
          );
          float surfaceTypeCode = texture2D(satelliteMap, categoryUv00).a * 6.0;
          float satelliteLandMask = dot(satelliteCategoryWeights, vec4(1.0));
          float landMask = mix(fallbackLand, satelliteLandMask, satelliteReady);
          float fallbackTypeCode = typedTerrain.a * 6.0;
          float typeCode = mix(fallbackTypeCode, surfaceTypeCode, satelliteReady);
          vec4 fallbackCategoryWeights = terrainClassWeights(fallbackTypeCode);
          vec4 categoryWeights = mix(fallbackCategoryWeights, satelliteCategoryWeights, satelliteReady);
          float riverMask = step(0.30, fallbackTypeCode) * step(fallbackTypeCode, 0.70);
          float closeDetail = 1.0 - smoothstep(3.42, 5.85, cameraDistance);
          float streamedDetailBlend = 0.0;
          vec3 detail = vec3(0.0);
          if (cameraDistance < 5.85) detail = crystalDetail(normalize(vSurface));
          // Build one exact geographic sample for both render modes. Sharing
          // it makes Strategic Review inherit the same ridges, valleys, and
          // coast detail as the satellite surface instead of using a separate
          // blurry close-up pattern.
          float closeDeltaU = vUv.x - closeDetailCenter.x;
          closeDeltaU -= floor(closeDeltaU + 0.5);
          vec2 closeUv = vec2(
            closeDeltaU / closeDetailSpan.x + 0.5,
            (vUv.y - closeDetailCenter.y) / closeDetailSpan.y + 0.5
          );
          vec2 closeEdgeDistance = min(closeUv, 1.0 - closeUv);
          float closeInside = step(0.0, closeEdgeDistance.x) * step(0.0, closeEdgeDistance.y);
          float closeFeather = smoothstep(0.0, 0.045, min(closeEdgeDistance.x, closeEdgeDistance.y));
          float closeZoom = 1.0 - smoothstep(3.43, 3.82, cameraDistance);
          float streamedCoverage = closeDetailReady * closeInside * closeFeather * closeZoom;
          vec3 streamedSharp = vec3(0.0);
          vec3 streamedCenter = vec3(0.0);
          vec3 streamedEast = vec3(0.0);
          vec3 streamedWest = vec3(0.0);
          vec3 streamedNorth = vec3(0.0);
          vec3 streamedSouth = vec3(0.0);
          if (streamedCoverage > 0.0) {
            vec2 closeTexel = vec2(1.0 / 2048.0);
            streamedCenter = texture2D(closeDetailMap, closeUv).rgb;
            streamedEast = texture2D(closeDetailMap, closeUv + vec2(closeTexel.x, 0.0)).rgb;
            streamedWest = texture2D(closeDetailMap, closeUv - vec2(closeTexel.x, 0.0)).rgb;
            streamedNorth = texture2D(closeDetailMap, closeUv + vec2(0.0, closeTexel.y)).rgb;
            streamedSouth = texture2D(closeDetailMap, closeUv - vec2(0.0, closeTexel.y)).rgb;
            vec3 streamedAverage = (streamedEast + streamedWest + streamedNorth + streamedSouth) * 0.25;
            streamedSharp = clamp(streamedCenter + (streamedCenter - streamedAverage) * 0.88, 0.0, 1.0);
          }
          // Refine the atlas only where its own land mask reaches a coast or
          // lake. This keeps dark forests intact while the photographic source
          // supplies exact shorelines instead of broad hand-drawn lake masks.
          float atlasLandMask = landMask;
          float streamedWater = streamedWaterEvidence(streamedCenter) * 0.44
            + streamedWaterEvidence(streamedEast) * 0.14
            + streamedWaterEvidence(streamedWest) * 0.14
            + streamedWaterEvidence(streamedNorth) * 0.14
            + streamedWaterEvidence(streamedSouth) * 0.14;
          float streamedCenterLuminance = dot(streamedCenter, vec3(0.299, 0.587, 0.114));
          float darkKnownWater = (1.0 - smoothstep(0.004, 0.026, streamedCenterLuminance))
            * (1.0 - smoothstep(0.22, 0.72, atlasLandMask));
          streamedWater = max(streamedWater, darkKnownWater);
          float streamedPhotographicLandMask = 1.0 - smoothstep(0.24, 0.70, streamedWater);
          // Refine only atlas water and the narrow transition around it. This
          // resolves real lake contours and tiny islands from the close source
          // while never punching false holes into known interior land.
          float waterOrCoastBand = 1.0 - smoothstep(0.56, 0.92, atlasLandMask);
          landMask = mix(landMask, streamedPhotographicLandMask, streamedCoverage * waterOrCoastBand);
          float categoryTotal = dot(categoryWeights, vec4(1.0));
          vec4 normalizedCategoryWeights = mix(
            vec4(1.0, 0.0, 0.0, 0.0),
            categoryWeights / max(categoryTotal, 0.0001),
            step(0.001, categoryTotal)
          );
          categoryWeights = normalizedCategoryWeights * landMask;
          // Do not blend the near-black source ocean into a slightly
          // antialiased land edge; that formed a false dark coastal "shadow."
          streamedDetailBlend = streamedCoverage * landMask * streamedPhotographicLandMask;
          vec3 satelliteBase = terrain.rgb;
          if (terrainMode < 0.5) {
            vec3 surfaceCenter;
            vec3 averageNeighbors;
            if (detailReady > 0.5) {
              // KTX2 compressed textures keep their source scanline order.
              // Flip only this sample path; the browser-decoded RGBA atlas
              // follows normal Three.js image-texture orientation.
              vec2 detailUv = vec2(vUv.x, 1.0 - vUv.y);
              vec2 surfaceTexel = vec2(1.0 / 16384.0, 1.0 / 8192.0);
              detailUv += detail.xy * surfaceTexel * closeDetail * 0.82;
              surfaceCenter = texture2D(detailMap, detailUv).rgb;
              averageNeighbors = (
                texture2D(detailMap, detailUv + vec2(surfaceTexel.x, 0.0)).rgb
                + texture2D(detailMap, detailUv - vec2(surfaceTexel.x, 0.0)).rgb
                + texture2D(detailMap, detailUv + vec2(0.0, surfaceTexel.y)).rgb
                + texture2D(detailMap, detailUv - vec2(0.0, surfaceTexel.y)).rgb
              ) * 0.25;
            } else {
              vec2 surfaceTexel = vec2(1.0 / 8192.0, 1.0 / 4096.0);
              surfaceCenter = earth.rgb;
              averageNeighbors = (
                texture2D(satelliteMap, vUv + vec2(surfaceTexel.x, 0.0)).rgb
                + texture2D(satelliteMap, vUv - vec2(surfaceTexel.x, 0.0)).rgb
                + texture2D(satelliteMap, vUv + vec2(0.0, surfaceTexel.y)).rgb
                + texture2D(satelliteMap, vUv - vec2(0.0, surfaceTexel.y)).rgb
              ) * 0.25;
            }
            float sourceSharpen = mix(0.48, 0.82, 1.0 - smoothstep(3.42, 4.75, cameraDistance));
            vec3 sharpenedEarth = clamp(surfaceCenter + (surfaceCenter - averageNeighbors) * sourceSharpen, 0.0, 1.0);
            satelliteBase = mix(terrain.rgb, sharpenedEarth, satelliteReady);
            satelliteBase = mix(satelliteBase, streamedSharp, streamedDetailBlend);
            own = texture2D(ownerMap, vUv);
            // Blue Marble's near-black ocean can read as a day/night shadow
            // when wrapped around a sphere. Normalize all open water to the
            // same illuminated blue while retaining only subtle source detail.
            float oceanDetail = clamp(dot(satelliteBase, vec3(0.299, 0.587, 0.114)) * 5.0, 0.0, 1.0);
            vec3 unshadowedOcean = vec3(0.018, 0.145, 0.245) * (0.94 + oceanDetail * 0.12);
            // Preserve the real photographed color and shoreline of close
            // lakes and coastal water. Only the planet-wide fallback ocean is
            // normalized to prevent a false day/night shadow.
            vec3 closeWater = mix(unshadowedOcean, streamedSharp, streamedCoverage * 0.92);
            satelliteBase = mix(closeWater, satelliteBase, landMask);
          }
          satelliteBase = mix(satelliteBase, vec3(0.014, 0.16, 0.27), riverMask * landMask * 0.92);
          vec3 strategicColor = vec3(0.025, 0.205, 0.34) * (1.0 - landMask)
            + vec3(0.29, 0.55, 0.24) * categoryWeights.x
            + vec3(0.83, 0.61, 0.25) * categoryWeights.y
            + vec3(0.42, 0.37, 0.32) * categoryWeights.z
            + vec3(0.91, 0.95, 0.98) * categoryWeights.w;
          vec3 streamedStrategicWater = mix(vec3(0.025, 0.205, 0.34), streamedSharp, 0.84);
          strategicColor = mix(
            strategicColor,
            streamedStrategicWater,
            streamedCoverage * (1.0 - landMask) * 0.94
          );
          strategicColor = mix(strategicColor, vec3(0.035, 0.39, 0.62), riverMask * landMask * 0.96);
          if (landMask > 0.5) {
            // Keep the categorical hue, but emboss it with the exact same
            // geographic pixels as Satellite view. This prevents a Mountain
            // category from becoming a smooth painted slab: the Alps,
            // Himalaya, Andes, valleys, and snow ridges remain visibly shared.
            vec3 strategicReliefSource = mix(earth.rgb, streamedSharp, streamedDetailBlend);
            float strategicLuminance = dot(strategicReliefSource, vec3(0.299, 0.587, 0.114));
            vec2 strategicTexel = vec2(1.0 / 8192.0, 1.0 / 4096.0);
            float strategicAverage = (
              dot(texture2D(satelliteMap, vUv + vec2(strategicTexel.x, 0.0)).rgb, vec3(0.299, 0.587, 0.114))
              + dot(texture2D(satelliteMap, vUv - vec2(strategicTexel.x, 0.0)).rgb, vec3(0.299, 0.587, 0.114))
              + dot(texture2D(satelliteMap, vUv + vec2(0.0, strategicTexel.y)).rgb, vec3(0.299, 0.587, 0.114))
              + dot(texture2D(satelliteMap, vUv - vec2(0.0, strategicTexel.y)).rgb, vec3(0.299, 0.587, 0.114))
            ) * 0.25;
            float photographicRelief = clamp(0.70 + strategicLuminance * 0.98 + (strategicLuminance - strategicAverage) * 2.6, 0.70, 1.34);
            strategicColor *= photographicRelief;
            // At maximum zoom the 500 m source carries substantially more
            // information than the planet-wide category atlas. Preserve that
            // real texture beneath a clear categorical tint so an 8K terrain
            // cell can never appear as a large flat square.
            strategicColor = mix(strategicColor, streamedSharp, streamedDetailBlend * 0.78);
          }
          vec3 color = terrainMode > 0.5 ? strategicColor : satelliteBase;
          if (terrainMode < 0.5) {
            float closeLandLift = mix(0.31, 0.075, streamedDetailBlend);
            color = mix(color, sqrt(max(color, vec3(0.0))), mix(0.055, closeLandLift, landMask));
          }
          if (terrainMode > 0.5) {
            color *= mix(1.0, 0.84 + smoothstep(0.35, 0.92, vElevation) * 0.18, categoryWeights.z);
            color = mix(color, vec3(0.94, 0.98, 1.0), categoryWeights.w * 0.42);
            color *= 1.08;
          }
          // The 8K source supplies the real geography. At close zoom, a
          // derivative-gated, spherical high-frequency reconstruction restores
          // natural ground texture between source pixels without allocating a
          // planet-sized 64K raster or streaming hundreds of terrain tiles.
          float reconstructedWeight = 1.0 - streamedDetailBlend * 0.62;
          float macroDetail = closeDetail * reconstructedWeight * (detail.x * 0.052 + detail.y * 0.038);
          float grainDetail = (1.0 - smoothstep(3.40, 4.35, cameraDistance)) * reconstructedWeight * detail.z;
          float terrainStrength = mix(1.0, 1.48, categoryWeights.z);
          terrainStrength = mix(terrainStrength, 0.55, categoryWeights.w);
          color *= 1.0 + landMask * terrainStrength * (macroDetail + grainDetail * 0.062);
          if (terrainMode > 0.5) {
            // Strategic colors remain categorical, but retain the exact same
            // high-resolution landform grain as the photographic surface.
            color = mix(color, color * (0.91 + detail.x * 0.13 + detail.z * 0.055), landMask * closeDetail * reconstructedWeight * 0.72);
          } else {
            float dryWeight = categoryWeights.y;
            float mountainWeight = categoryWeights.z;
            float openWeight = categoryWeights.x;
            color += closeDetail * (
              openWeight * vec3(-0.012, 0.026, -0.014) * detail.y
              + dryWeight * vec3(0.035, 0.018, -0.022) * detail.x
              + mountainWeight * vec3(0.035, 0.026, 0.020) * detail.z
            );
          }
          // The last portion of the zoom range is closer than any practical
          // single global atlas can cover at screen resolution. Synthesize a
          // bounded erosion/ridge octave from the same sphere-anchored field
          // so the surface gains crisp local structure instead of exposing
          // magnified source texels. This fades out before normal battle zoom.
          float ultraClose = (1.0 - smoothstep(3.42, 3.76, cameraDistance)) * reconstructedWeight;
          float erosion = detail.x * 0.48 + detail.y * 0.34 + detail.z * 0.18;
          float smallRidges = pow(1.0 - abs(detail.x), 3.0) - 0.36;
          float ultraStrength = typeCode > 4.35 && typeCode < 5.55 ? 0.31 : typeCode > 5.55 ? 0.11 : 0.20;
          color *= 1.0 + landMask * ultraClose * (erosion * ultraStrength + smallRidges * 0.13);
          if (terrainMode < 0.5 && typeCode > 4.35 && typeCode < 5.55) {
            color += landMask * ultraClose * smallRidges * vec3(0.035, 0.031, 0.026);
          }
          if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.92) {
            float gray = dot(color, vec3(0.299, 0.587, 0.114));
            float pulse = 0.88 + 0.055 * sin(time * 1.7 + vUv.x * 42.0);
            color = mix(color, vec3(gray * pulse), 0.72);
          } else if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.82) {
            float stripe = step(0.5, fract((vUv.x + vUv.y) * 160.0));
            color = mix(color, vec3(0.9, 0.16, 0.045), 0.48 + stripe * 0.16);
          } else if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.70) {
            color = mix(color, own.rgb, 0.24);
          } else if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.02) {
            float seed = fract(dot(own.rgb, vec3(12.9898, 78.233, 37.719)));
            float family = floor(seed * 4.0);
            float pattern = 0.0;
            if (family < 1.0) {
              pattern = smoothstep(0.32, 0.68, sin((vUv.x + vUv.y) * 520.0 + seed * 17.0) * 0.5 + 0.5);
            } else if (family < 2.0) {
              vec2 grid = abs(fract(vUv * vec2(210.0, 105.0) + seed) - 0.5);
              pattern = 1.0 - smoothstep(0.07, 0.15, min(grid.x, grid.y));
            } else if (family < 3.0) {
              vec2 dots = fract(vUv * vec2(180.0, 90.0) + seed) - 0.5;
              pattern = 1.0 - smoothstep(0.13, 0.24, length(dots));
            } else {
              pattern = smoothstep(0.28, 0.72, sin(vUv.x * 430.0 + sin(vUv.y * 88.0) * 2.4 + seed * 13.0) * 0.5 + 0.5);
            }
            vec3 patternedOwner = mix(own.rgb * 0.78, mix(own.rgb, vec3(1.0), 0.34), pattern * 0.62);
            color = mix(color, patternedOwner, own.a > 0.60 ? 0.28 : 0.22);
          }

          if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.02) {
            vec4 battle = texture2D(battleMap, vUv);
            if (battle.a > 0.01) {
              // Interwoven nation colors only at active reciprocal fronts.
              // Ownership and its boundary remain intact beneath this layer.
              float weave = 0.5 + 0.5 * sin((vUv.x + vUv.y) * 5100.0 - time * 2.4);
              vec3 mixedNations = mix(own.rgb, battle.rgb, 0.15 + weave * 0.70);
              float pulse = 0.66 + 0.07 * sin(time * 3.0);
              color = mix(color, mixedNations, battle.a * pulse);
            }
          }

          float edge = 0.0;
          if (showOwnership > 0.5 && terrainMode < 0.5) {
            vec4 left = texture2D(ownerMap, vUv - vec2(ownerTexel.x * 0.7, 0.0));
            vec4 up = texture2D(ownerMap, vUv + vec2(0.0, ownerTexel.y * 0.7));
            edge = max(ownerDelta(own, left), ownerDelta(own, up));
          }
          if (showOwnership > 0.5 && landMask > 0.5 && own.a > 0.02) {
            vec3 borderColor = own.a > 0.92 ? vec3(0.25, 0.22, 0.16) : mix(own.rgb, vec3(1.0), 0.48);
            color = mix(color, borderColor, edge * (own.a > 0.60 && own.a < 0.70 ? 0.38 : 0.28));
          }

          // Anchor water motion in 3D surface space. Longitude UVs converge at
          // the poles and previously turned ordinary wave bands into radial
          // dark spokes that could be mistaken for a globe shadow.
          vec3 wavePoint = normalize(vSurface);
          float waveA = sin(dot(wavePoint, vec3(113.0, 61.0, 83.0)) + time * 0.7);
          float waveB = sin(dot(wavePoint, vec3(-79.0, 127.0, 47.0)) - time * 0.43);
          float waveC = sin(dot(wavePoint, vec3(157.0, -53.0, 101.0)) + time * 1.05);
          float waves = waveA * 0.46 + waveB * 0.36 + waveC * 0.18;
          color *= 1.0 + (1.0 - landMask) * waves * 0.018;
          // The globe is deliberately unlit. Brightness never depends on a sun,
          // camera angle, surface normal, or which side of Earth is visible.
          // Elevation remains geometric and water keeps a tiny animated color
          // variation, but neither can cast or imitate a hemispheric shadow.
          float relief = mix(0.98, 1.06, smoothstep(0.2, 0.9, vElevation));
          color *= mix(1.18, 1.035, streamedCoverage);
          color *= mix(1.0, relief, landMask);
          color += (1.0 - landMask) * vec3(0.002, 0.007, 0.014);
          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });
    this.globe = new THREE.Mesh(new THREE.SphereGeometry(GLOBE_RADIUS, globeWidthSegments, globeHeightSegments), material);
    this.globe.rotation.y = -Math.PI / 2;
    this.scene.add(this.globe);
    this.spawnMarker = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.19, 8), new THREE.MeshBasicMaterial({ color: 0x76fff4, transparent: true, opacity: 0.9 }));
    const arrow = new THREE.BufferGeometry();
    arrow.setAttribute("position", new THREE.Float32BufferAttribute([
      -0.008, 0, -0.003, 0, 0, 0.011, 0, 0, 0.004,
      0, 0, 0.011, 0.008, 0, -0.003, 0, 0, 0.004,
    ], 3));
    this.advanceMarkers = new THREE.InstancedMesh(arrow, new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false,
    }), 128);
    this.advanceMarkers.count = 0;
    this.advanceMarkers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.advanceMarkers.frustumCulled = false;
    this.scene.add(this.advanceMarkers);
    this.missileRoutes = this.createRouteSegments(this.missileRoutePositions, 0xff8b42, 0.56);
    this.shipRoutes = this.createRouteSegments(this.shipRoutePositions, 0x7ce8eb, 0.32);
    this.createBuildingBatches();
    this.createMissileBatches();
    this.createShipBatches();
    this.buildingLevelBands = new THREE.InstancedMesh(
      new THREE.TorusGeometry(0.013, 0.001, 4, 12).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffd56a, transparent: true, opacity: 0.92 }),
      MAX_BUILDING_INSTANCES,
    );
    this.buildingLevelBands.count = 0;
    this.buildingLevelBands.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.buildingLevelBands.frustumCulled = false;
    this.strategicMarkers = new THREE.InstancedMesh(
      new THREE.TorusGeometry(0.055, 0.007, 4, 16).rotateX(Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x7ff8dc, transparent: true, opacity: 0.95, depthWrite: false }),
      MAX_BUILDING_INSTANCES,
    );
    this.strategicMarkers.count = 0;
    this.strategicMarkers.visible = false;
    this.strategicMarkers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.strategicMarkers.frustumCulled = false;
    this.strategicRanges = this.createRouteSegments(this.strategicRangePositions, 0x72f5d5, 0.64);
    this.strategicRanges.visible = false;
    this.fortressRanges = this.createRouteSegments(this.fortressRangePositions, 0xff9b58, 0.72);
    this.fortressRanges.visible = false;
    this.buildingGroup.add(this.buildingLevelBands, this.strategicMarkers, this.strategicRanges, this.fortressRanges);
    this.missileGroup.add(this.missileRoutes, ...this.missileBatches.values());
    this.shipGroup.add(this.shipRoutes, ...this.shipBatches.values());
    this.scene.add(this.buildingGroup, this.missileGroup, this.shipGroup, this.spawnMarker);
    this.addStars();

    this.renderer.domElement.addEventListener("pointerdown", (event) => this.pointerIntent.down(event.pointerId, event.button, event.clientX, event.clientY));
    this.renderer.domElement.addEventListener("pointermove", (event) => this.pointerIntent.move(event.pointerId, event.clientX, event.clientY));
    this.renderer.domElement.addEventListener("pointercancel", () => this.pointerIntent.cancel());
    this.renderer.domElement.addEventListener("pointerup", (event) => {
      if (!this.pointerIntent.up(event.pointerId, event.button, event.clientX, event.clientY)) return;
      if (event.button === 2) {
        const cell = this.cellAtPointer(event.clientX, event.clientY);
        if (cell >= 0) this.commandHandler(cell, event.clientX, event.clientY);
        return;
      }
      if (event.button !== 0) return;
      const warshipId = this.warshipAtPointer(event.clientX, event.clientY);
      if (warshipId >= 0 && this.entityHandler("warship", warshipId)) return;
      const rawCell = this.cellAtPointer(event.clientX, event.clientY);
      const cell = this.buildingCellAtPointer(event.clientX, event.clientY) ?? rawCell;
      if (cell >= 0) this.selectHandler(cell, rawCell);
    });
    this.renderer.domElement.addEventListener("contextmenu", (event) => {
      event.preventDefault();
    });
    window.addEventListener("resize", () => this.resize());
    this.resize();
  }

  onSelect(handler: (cell: number, rawCell: number) => void): void {
    this.selectHandler = handler;
  }

  onCommand(handler: (cell: number, clientX: number, clientY: number) => void): void {
    this.commandHandler = handler;
  }

  onEntitySelect(handler: (kind: "warship", id: number) => boolean): void {
    this.entityHandler = handler;
  }

  private createRouteSegments(positions: Float32Array, color: number, opacity: number): THREE.LineSegments {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setDrawRange(0, 0);
    const lines = new THREE.LineSegments(
      geometry,
      new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false }),
    );
    lines.frustumCulled = false;
    return lines;
  }

  private createBuildingBatches(): void {
    const shapes: BuildingShape[] = ["capital", "city", "fortress", "port", "university", "market", "silo", "sam", "archive", "exchange", "command", "gardens", "mars"];
    for (const shape of shapes) {
      const geometry = buildingModel(shape);
      for (const style of ["complete", "progress", "damaged"] as BuildingStyle[]) {
        const material = new THREE.MeshBasicMaterial({
          color: style === "damaged" ? 0x66615b : 0xffffff,
          vertexColors: true,
          transparent: style === "progress",
          opacity: style === "progress" ? 0.68 : 1,
          wireframe: style === "progress",
        });
        const mesh = new THREE.InstancedMesh(geometry, material, MAX_BUILDING_INSTANCES);
        mesh.name = `building-${shape}-${style}`;
        mesh.count = 0;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.frustumCulled = false;
        this.buildingBatches.set(`${shape}:${style}`, mesh);
        this.buildingGroup.add(mesh);
      }
    }
  }

  private createMissileBatches(): void {
    const definitions: Array<[MissileVisual, THREE.BufferGeometry, number]> = [
      ["atomic", new THREE.ConeGeometry(0.021, 0.082, 7), 0xffc14d],
      ["hydrogen", new THREE.ConeGeometry(0.027, 0.105, 8), 0xff755e],
      ["mirv", new THREE.CylinderGeometry(0.019, 0.028, 0.09, 7), 0xeaa1ff],
      ["warhead", new THREE.OctahedronGeometry(0.031, 0), 0xffe0a1],
      ["interceptor", new THREE.ConeGeometry(0.014, 0.065, 6), 0xa9f5ff],
      ["airburst", new THREE.SphereGeometry(0.045, 7, 5), 0xffe7a0],
    ];
    for (const [key, geometry, color] of definitions) {
      const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial({ color }), MAX_MISSILE_INSTANCES);
      mesh.count = 0;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      this.missileBatches.set(key, mesh);
    }
  }

  private createShipBatches(): void {
    const definitions: Array<["fleet" | "trade" | "warship" | "pulse", THREE.BufferGeometry, THREE.Material]> = [
      ["fleet", shipModel("fleet"), new THREE.MeshBasicMaterial({ vertexColors: true })],
      ["trade", shipModel("trade"), new THREE.MeshBasicMaterial({ vertexColors: true })],
      ["warship", shipModel("warship"), new THREE.MeshBasicMaterial({ vertexColors: true })],
      ["pulse", new THREE.SphereGeometry(0.016, 5, 5), new THREE.MeshBasicMaterial({ color: 0xffb45a })],
    ];
    for (const [key, geometry, material] of definitions) {
      const mesh = new THREE.InstancedMesh(geometry, material, MAX_SHIP_INSTANCES);
      mesh.count = 0;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      this.shipBatches.set(key, mesh);
    }
  }

  private setInstanceTransform(mesh: THREE.InstancedMesh, index: number, position: THREE.Vector3, normal: THREE.Vector3, scale: number): void {
    if (index >= mesh.instanceMatrix.count) return;
    this.transformQuaternion.setFromUnitVectors(UP_VECTOR, normal);
    this.transformScale.setScalar(scale);
    this.transformMatrix.compose(position, this.transformQuaternion, this.transformScale);
    mesh.setMatrixAt(index, this.transformMatrix);
  }

  private setShipTransform(mesh: THREE.InstancedMesh, index: number, position: THREE.Vector3, heading: THREE.Vector3, scale: number): void {
    if (index >= mesh.instanceMatrix.count) return;
    const normal = position.clone().normalize();
    const forward = heading.clone().addScaledVector(normal, -heading.dot(normal));
    if (forward.lengthSq() < 1e-10) forward.set(0, 1, 0).addScaledVector(normal, -normal.y);
    if (forward.lengthSq() < 1e-10) forward.set(1, 0, 0);
    forward.normalize();
    const right = new THREE.Vector3().crossVectors(normal, forward).normalize();
    this.transformMatrix.makeBasis(right, normal, forward);
    this.transformMatrix.scale(this.transformScale.setScalar(scale));
    this.transformMatrix.setPosition(position);
    mesh.setMatrixAt(index, this.transformMatrix);
  }

  private routeHeading(route: number[] | undefined, progress: number, source: number, target: number): THREE.Vector3 {
    const point = (t: number): THREE.Vector3 => route?.length
      ? routePathPosition(route, t, this.world, 1)
      : routePosition(source, target, t, this.world, 1);
    const step = 0.25 / Math.max(1, (route?.length ?? 2) - 1);
    return point(Math.min(1, progress + step)).sub(point(Math.max(0, progress - step)));
  }

  private cellAtPointer(clientX: number, clientY: number): number {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    // Analytic sphere picking avoids testing ~600k triangles on every click.
    // Refine against the same elevation sample used by structure placement.
    this.pickSphere.radius = GLOBE_RADIUS * 1.028;
    let cell = -1;
    for (let iteration = 0; iteration < 4; iteration++) {
      const hit = this.raycaster.ray.intersectSphere(this.pickSphere, this.pickPoint);
      if (!hit) return -1;
      hit.normalize().applyAxisAngle(ROTATION_AXIS, Math.PI / 2);
      const theta = Math.atan2(hit.z, -hit.x);
      const lon = ((theta * 180 / Math.PI + 360) % 360) - 180;
      const lat = Math.asin(THREE.MathUtils.clamp(hit.y, -1, 1)) * 180 / Math.PI;
      cell = lonLatToCell(lon, lat, this.world);
      this.pickSphere.radius = this.terrainRadius(cell);
    }
    return cell;
  }

  private buildingCellAtPointer(clientX: number, clientY: number): number | undefined {
    let closestCell: number | undefined;
    let closestDistance = 30;
    for (const building of this.simulation.buildings) {
      if (building.integrity <= 0 || (building.owner !== this.simulation.playerId && building.state !== "completed")) continue;
      const point = this.screenPositionForCell(building.cell);
      if (!point.visible) continue;
      const distance = Math.hypot(point.x - clientX, point.y - clientY);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestCell = building.cell;
      }
    }
    return closestCell;
  }

  private currentWarshipPosition(warship: Warship): THREE.Vector3 {
    if ((warship.state === "moving" || warship.state === "engaging") && warship.routeCells?.length && warship.moveStartTick !== undefined && warship.moveArrivalTick !== undefined) {
      const progress = THREE.MathUtils.clamp(
        (this.simulation.tick - warship.moveStartTick)
          / Math.max(1, warship.moveArrivalTick - warship.moveStartTick),
        0,
        1,
      );
      return routePathPosition(warship.routeCells, progress, this.world, GLOBE_RADIUS + 0.018);
    }
    // Idle vessels stay in their actual water cell. The old sideways patrol
    // animation could shift a ship hundreds of km onto the neighboring land.
    return surfaceVector(warship.cell, this.world, GLOBE_RADIUS + 0.018);
  }

  private warshipAtPointer(clientX: number, clientY: number): number {
    let closestId = -1;
    let closestDistance = 34;
    for (const warship of this.simulation.warships) {
      if (!warship.active || warship.owner !== this.simulation.playerId) continue;
      const position = this.currentWarshipPosition(warship);
      if (position.clone().normalize().dot(this.camera.position.clone().normalize()) <= 0.02) continue;
      const projected = position.clone().project(this.camera);
      const x = (projected.x * 0.5 + 0.5) * this.host.clientWidth;
      const y = (-projected.y * 0.5 + 0.5) * this.host.clientHeight;
      const distance = Math.hypot(x - clientX, y - clientY);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestId = warship.id;
      }
    }
    return closestId;
  }

  private createTerrainTexture(): THREE.DataTexture {
    const terrain = this.world.visualTerrain ?? this.world.terrain;
    const elevation = this.world.visualElevation ?? this.world.elevation;
    const width = this.world.visualWidth ?? this.world.width;
    const heightPixels = this.world.visualHeight ?? this.world.height;
    const pixels = new Uint8Array(width * heightPixels * 4);
    for (let index = 0; index < terrain.length; index += 1) {
      const kind = terrain[index] as TerrainKind;
      const height = elevation[index] / 255;
      const x = index % width;
      const y = Math.floor(index / width);
      const latitude = Math.abs(y / heightPixels - 0.5) * 2;
      const broad = rasterNoise(x, y, 155, 43) * 0.6 + rasterNoise(x, y, 430, 71) * 0.4;
      const detail = rasterNoise(x, y, 38, 113) * 0.55 + rasterNoise(x, y, 92, 151) * 0.45;
      const fine = rasterNoise(x, y, 13, 197);
      const leftX = (x - 1 + width) % width;
      const rightX = (x + 1) % width;
      const upY = Math.max(0, y - 1);
      const downY = Math.min(heightPixels - 1, y + 1);
      const leftHeight = elevation[y * width + leftX] / 255;
      const rightHeight = elevation[y * width + rightX] / 255;
      const upHeight = elevation[upY * width + x] / 255;
      const downHeight = elevation[downY * width + x] / 255;
      // Symmetric relief detail can brighten steep terrain but never darkens a
      // directional face, so the generated fallback cannot contain a fake sun
      // shadow either.
      const reliefHighlight = kind === TerrainKind.Ocean
        ? 1
        : 1 + THREE.MathUtils.clamp((Math.abs(leftHeight - rightHeight) + Math.abs(downHeight - upHeight)) * 4, 0, 0.14);
      let red: number;
      let green: number;
      let blue: number;
      if (kind === TerrainKind.Ocean) {
        const neighborLand = terrain[y * width + leftX] !== TerrainKind.Ocean
          || terrain[y * width + rightX] !== TerrainKind.Ocean
          || terrain[upY * width + x] !== TerrainKind.Ocean
          || terrain[downY * width + x] !== TerrainKind.Ocean;
        const oceanTone = 0.72 + broad * 0.17 + detail * 0.045 - latitude * 0.04;
        const shallow = neighborLand ? 0.38 : 0;
        red = 3 * oceanTone + shallow * 15;
        green = 28 * oceanTone + shallow * 74;
        blue = 58 * oceanTone + shallow * 82;
      } else {
        const moisture = THREE.MathUtils.clamp(broad * 0.72 + detail * 0.28 - latitude * 0.13, 0, 1);
        const upland = THREE.MathUtils.smoothstep(height, 0.12, 0.38);
        const seasonalDryness = THREE.MathUtils.clamp(detail * 0.6 + latitude * 0.25 - moisture * 0.45, 0, 1);
        const tropical = THREE.MathUtils.clamp(1 - latitude * 2.1, 0, 1) * moisture;
        red = 35 + (1 - moisture) * 55 + seasonalDryness * 25 + upland * 17 + fine * 5 - tropical * 8;
        green = 68 + moisture * 67 - seasonalDryness * 23 - upland * 15 + fine * 7 + tropical * 11;
        blue = 29 + moisture * 23 + upland * 12 + fine * 3;
        const aridWeight = kind === TerrainKind.Desert
          ? 0.7
          : THREE.MathUtils.clamp(seasonalDryness * 0.2 - moisture * 0.08, 0, 0.18);
        const sandLight = 0.78 + broad * 0.15 + detail * 0.07;
        red = THREE.MathUtils.lerp(red, 202 * sandLight, aridWeight);
        green = THREE.MathUtils.lerp(green, 160 * sandLight, aridWeight);
        blue = THREE.MathUtils.lerp(blue, 88 * (0.88 + broad * 0.12), aridWeight);
        const rockWeight = kind === TerrainKind.Mountain
          ? THREE.MathUtils.clamp(0.48 + height * 0.32, 0, 0.82)
          : THREE.MathUtils.smoothstep(height, 0.48, 0.82) * 0.24;
        const rockTone = 67 + broad * 31 + detail * 13 + height * 29;
        red = THREE.MathUtils.lerp(red, rockTone * 1.03, rockWeight);
        green = THREE.MathUtils.lerp(green, rockTone, rockWeight);
        blue = THREE.MathUtils.lerp(blue, rockTone * 0.91, rockWeight);
        const snowWeight = kind === TerrainKind.Snow
          ? 0.94
          : kind === TerrainKind.Mountain
            ? THREE.MathUtils.smoothstep(height + fine * 0.018, 0.91, 0.99) * 0.82
            : 0;
        red = THREE.MathUtils.lerp(red, 218 + broad * 15, snowWeight);
        green = THREE.MathUtils.lerp(green, 230 + broad * 13, snowWeight);
        blue = THREE.MathUtils.lerp(blue, 237 + broad * 11, snowWeight);
        red *= reliefHighlight;
        green *= reliefHighlight;
        blue *= reliefHighlight;
      }
      const isRiver = (this.world.visualRiverMask?.[index] ?? 0) > 0;
      if (isRiver) {
        const riverLight = 0.78 + broad * 0.12 + detail * 0.05;
        red = 7 * riverLight;
        green = 66 * riverLight;
        blue = 104 * riverLight;
      }
      const landLight = kind === TerrainKind.Ocean || isRiver ? 1 : 0.94 + height * 0.12;
      pixels[index * 4] = Math.round(THREE.MathUtils.clamp(red * landLight, 0, 255));
      pixels[index * 4 + 1] = Math.round(THREE.MathUtils.clamp(green * landLight, 0, 255));
      pixels[index * 4 + 2] = Math.round(THREE.MathUtils.clamp(blue * landLight, 0, 255));
      // Pack elevation into alpha so the renderer needs one full-resolution
      // Earth texture instead of separate color and elevation allocations.
      pixels[index * 4 + 3] = kind === TerrainKind.Ocean || isRiver ? 0 : Math.max(1, elevation[index]);
    }
    const texture = new THREE.DataTexture(pixels, width, heightPixels, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = true;
    texture.wrapS = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    texture.anisotropy = Math.min(this.performanceMode ? 2 : 4, this.renderer.capabilities.getMaxAnisotropy());
    return texture;
  }

  private createTerrainModeTexture(): THREE.DataTexture {
    const sourceTerrain = this.world.visualTerrain ?? this.world.terrain;
    const sourceElevation = this.world.visualElevation ?? this.world.elevation;
    const sourceRiver = this.world.visualRiverMask;
    const sourceWidth = this.world.visualWidth ?? this.world.width;
    const sourceHeight = this.world.visualHeight ?? this.world.height;
    const width = Math.min(2048, sourceWidth);
    const height = Math.min(1024, sourceHeight);
    const pixels = new Uint8Array(width * height * 4);
    const colors: Record<TerrainKind, [number, number, number]> = {
      [TerrainKind.Ocean]: [7, 50, 84],
      [TerrainKind.Open]: [88, 151, 72],
      [TerrainKind.Desert]: [218, 171, 76],
      [TerrainKind.Forest]: [88, 151, 72],
      [TerrainKind.Tundra]: [222, 237, 242],
      [TerrainKind.Mountain]: [112, 101, 89],
      [TerrainKind.Snow]: [222, 237, 242],
    };
    for (let y = 0; y < height; y += 1) {
      const sourceY = Math.min(sourceHeight - 1, Math.floor((y + 0.5) * sourceHeight / height));
      for (let x = 0; x < width; x += 1) {
        const sourceX = Math.min(sourceWidth - 1, Math.floor((x + 0.5) * sourceWidth / width));
        const sourceIndex = sourceY * sourceWidth + sourceX;
        const kind = sourceTerrain[sourceIndex] as TerrainKind;
        const river = (sourceRiver?.[sourceIndex] ?? 0) > 0;
        const color = river ? [20, 132, 185] : colors[kind];
        const elevation = sourceElevation[sourceIndex] / 255;
        const organicShade = 0.965 + (rasterNoise(sourceX, sourceY, 54, 313) - 0.5) * 0.07;
        const shade = (kind === TerrainKind.Ocean || river ? 1 : 0.9 + elevation * 0.16) * organicShade;
        const index = (y * width + x) * 4;
      pixels[index] = Math.round(color[0] * shade);
      pixels[index + 1] = Math.round(color[1] * shade);
      pixels[index + 2] = Math.round(color[2] * shade);
        // River uses a dedicated half-step below Grassland.
        pixels[index + 3] = river ? 21 : Math.round((kind / TerrainKind.Snow) * 255);
      }
    }
    const texture = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.flipY = true;
    texture.wrapS = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    texture.anisotropy = Math.min(this.performanceMode ? 2 : 4, this.renderer.capabilities.getMaxAnisotropy());
    return texture;
  }

  private addStars(): void {
    const positions: number[] = [];
    const starCount = this.performanceMode ? 420 : 650;
    for (let i = 0; i < starCount; i += 1) {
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
    this.ownerPixels.fill(0);
    const active = new Map<number, "candidate" | "active">();
    for (const status of encirclements) for (const cell of status.cells) active.set(cell, status.state);
    const colorCache = new Map<number, [number, number, number, number]>();
    for (const nation of nations) colorCache.set(nation.id, encodedColor(new THREE.Color(nation.color), nation.id === this.simulation.playerId ? 0.68 : 0.54));
    const falloutColor = encodedColor(new THREE.Color("#e33018"), 0.86);
    const activeColor = encodedColor(new THREE.Color("#ff2d1e"), 0.88);
    const candidateColor = encodedColor(new THREE.Color("#ffab24"), 0.77);
    const tribeColor = encodedColor(new THREE.Color("#777168"), 0.96);
    for (let cell = 0; cell < this.simulation.owner.length; cell += 1) {
      if (this.simulation.falloutUntil[cell] > this.simulation.tick) {
        this.writeOwnerCell(cell, falloutColor);
        continue;
      }
      const owner = this.simulation.owner[cell];
      if (owner <= 0) continue;
      const nation = nations[owner - 1];
      if (!nation) continue;
      const state = active.get(cell);
      if (state === "active") this.writeOwnerCell(cell, activeColor);
      else if (state === "candidate") this.writeOwnerCell(cell, candidateColor);
      else if (nation.kind === "tribe") this.writeOwnerCell(cell, tribeColor);
      else this.writeOwnerCell(cell, colorCache.get(owner)!);
    }
    this.ownerTexture.needsUpdate = true;
    this.ownershipTextureUploads += 1;
  }

  private updateMutualBattles(attacks: AttackFront[], nations: Nation[]): void {
    const signature = attacks.filter((front) => front.active && !front.retreating && front.troops > 0)
      .map((front) => `${front.id}:${front.attacker}:${front.defender}:${front.frontCell}`).join("|") + `:${this.simulation.mapRevision}`;
    if (signature === this.lastBattleSignature) return;
    this.lastBattleSignature = signature;
    const zones = mutualBattleZones(attacks, this.simulation.owner, this.world);
    this.mutualFrontIds = new Set(zones.flatMap((zone) => zone.fronts));
    if (!zones.length && !this.battleCells.size) return;
    for (const cell of this.battleCells) this.battlePixels.fill(0, cell * 4, cell * 4 + 4);
    this.battleCells.clear();
    this.mutualBattleCount = zones.length;
    const colors = new Map(nations.map((nation) => [nation.id, encodedColor(new THREE.Color(nation.color), 1)]));
    for (const zone of zones) for (const cell of zone.cells) {
      const opponent = zone.nations.find((nation) => nation !== this.simulation.owner[cell])!;
      const color = colors.get(opponent);
      if (!color || this.simulation.falloutUntil[cell] > this.simulation.tick) continue;
      this.battlePixels.set(color, cell * 4);
      this.battleCells.add(cell);
    }
    this.battleTexture.needsUpdate = true;
  }

  private terrainRadius(cell: number): number {
    // Match the displacement shader instead of burying mountain buildings or
    // suspending lowland buildings at one fixed altitude.
    const { width, height, data } = this.terrainTexture.image;
    const x = (cell % this.world.width + 0.5) * width / this.world.width - 0.5;
    const y = (Math.floor(cell / this.world.width) + 0.5) * height / this.world.height - 0.5;
    const sample = (sx: number, sy: number): number => Number(data[(Math.max(0, Math.min(height - 1, sy)) * width + (sx + width) % width) * 4 + 3]) / 255;
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const heightValue = THREE.MathUtils.lerp(THREE.MathUtils.lerp(sample(ix, iy), sample(ix + 1, iy), fx), THREE.MathUtils.lerp(sample(ix, iy + 1), sample(ix + 1, iy + 1), fx), fy);
    return GLOBE_RADIUS * (1 + Math.pow(heightValue, 1.42) * 0.028);
  }

  private writeOwnerCell(cell: number, color: readonly [number, number, number, number]): void {
    const sourceX = cell % this.world.width;
    const sourceY = Math.floor(cell / this.world.width);
    const baseX = sourceX * 2;
    const baseY = sourceY * 2;
    for (let offsetY = 0; offsetY < 2; offsetY += 1) {
      for (let offsetX = 0; offsetX < 2; offsetX += 1) {
        const index = ((baseY + offsetY) * this.ownerTextureWidth + baseX + offsetX) * 4;
        this.ownerPixels[index] = color[0];
        this.ownerPixels[index + 1] = color[1];
        this.ownerPixels[index + 2] = color[2];
        this.ownerPixels[index + 3] = color[3];
      }
    }
  }

  private updateBuildings(buildings: Building[]): void {
    const signature = buildings.map((building) => `${building.id}:${building.type}:${building.cell}:${building.owner}:${this.simulation.nations[building.owner - 1]?.era}:${building.state}:${building.level}:${Math.floor(building.progress / 10)}:${building.buildTicks}:${building.integrity}`).join("|");
    if (signature === this.lastStructureSignature) return;
    this.lastStructureSignature = signature;
    const counts = new Map<string, number>();
    for (const key of this.buildingBatches.keys()) counts.set(key, 0);
    let levelBandCount = 0;
    let strategicMarkerCount = 0;
    let strategicRangeSegments = 0;
    let fortressRangeSegments = 0;
    for (const building of buildings) {
      if (building.integrity <= 0 && !building.wonder) continue;
      const shape: BuildingShape = building.type;
      const style: BuildingStyle = building.state === "damaged"
        ? "damaged"
        : building.state === "constructing" || building.state === "repairing" || building.state === "upgrading"
          ? "progress"
          : "complete";
      const key = `${shape}:${style}`;
      const batch = this.buildingBatches.get(key)!;
      const index = counts.get(key) ?? 0;
      if (index >= MAX_BUILDING_INSTANCES) continue;
      const normal = surfaceVector(building.cell, this.world, 1).normalize();
      const progress = building.state === "constructing" || building.state === "repairing" || building.state === "upgrading" ? Math.max(0.08, building.progress / Math.max(1, building.buildTicks)) : 1;
      const baseRadius = this.terrainRadius(building.cell) + 0.003;
      this.transformPosition.copy(normal).multiplyScalar(baseRadius);
      const levelScale = 1 + Math.min(0.65, Math.max(0, building.level - 1) * 0.015);
      const scale = (0.35 + progress * 0.65) * levelScale * 0.72;
      this.setInstanceTransform(batch, index, this.transformPosition, normal, scale);
      counts.set(key, index + 1);
      if (building.level > 1 && levelBandCount < MAX_BUILDING_INSTANCES) {
        this.transformPosition.copy(normal).multiplyScalar(baseRadius + 0.012 + Math.min(0.01, Math.log10(building.level) * 0.004));
        this.setInstanceTransform(this.buildingLevelBands, levelBandCount, this.transformPosition, normal, 0.78 + Math.min(0.7, Math.log2(building.level) * 0.12));
        levelBandCount += 1;
      }
      if (this.ownershipVisible || !["sam", "silo", "fortress"].includes(building.type) || building.state !== "completed") continue;
      this.transformPosition.copy(normal).multiplyScalar(GLOBE_RADIUS + 0.045);
      this.setInstanceTransform(this.strategicMarkers, strategicMarkerCount, this.transformPosition, normal, building.type === "silo" ? 1.22 : building.type === "fortress" ? 0.88 : 1);
      strategicMarkerCount += 1;
      if (building.type === "fortress") {
        const angularRadius = 450 / 6371;
        const basisA = new THREE.Vector3().crossVectors(normal, Math.abs(normal.y) < 0.9 ? UP_VECTOR : new THREE.Vector3(1, 0, 0)).normalize();
        const basisB = new THREE.Vector3().crossVectors(normal, basisA).normalize();
        let previous = normal.clone().multiplyScalar(Math.cos(angularRadius))
          .add(basisA.clone().multiplyScalar(Math.sin(angularRadius))).normalize().multiplyScalar(GLOBE_RADIUS + 0.037);
        for (let segment = 1; segment <= 36 && fortressRangeSegments < MAX_STRATEGIC_RANGE_SEGMENTS; segment += 1) {
          const angle = segment / 36 * Math.PI * 2;
          const current = normal.clone().multiplyScalar(Math.cos(angularRadius))
            .add(basisA.clone().multiplyScalar(Math.sin(angularRadius) * Math.cos(angle)))
            .add(basisB.clone().multiplyScalar(Math.sin(angularRadius) * Math.sin(angle)))
            .normalize().multiplyScalar(GLOBE_RADIUS + 0.037);
          const offset = fortressRangeSegments * 6;
          this.fortressRangePositions[offset] = previous.x;
          this.fortressRangePositions[offset + 1] = previous.y;
          this.fortressRangePositions[offset + 2] = previous.z;
          this.fortressRangePositions[offset + 3] = current.x;
          this.fortressRangePositions[offset + 4] = current.y;
          this.fortressRangePositions[offset + 5] = current.z;
          fortressRangeSegments += 1;
          previous = current;
        }
        continue;
      }
      if (building.type !== "sam") continue;
      const nation = this.simulation.nations[building.owner - 1];
      const rangeKm = (nation?.era === "Space" ? 1200 : 900) * (1 + Math.max(0, building.level - 1) * 0.02);
      const angularRadius = rangeKm / 6371;
      const basisA = new THREE.Vector3().crossVectors(normal, Math.abs(normal.y) < 0.9 ? UP_VECTOR : new THREE.Vector3(1, 0, 0)).normalize();
      const basisB = new THREE.Vector3().crossVectors(normal, basisA).normalize();
      let previous = normal.clone().multiplyScalar(Math.cos(angularRadius))
        .add(basisA.clone().multiplyScalar(Math.sin(angularRadius))).normalize().multiplyScalar(GLOBE_RADIUS + 0.036);
      for (let segment = 1; segment <= 48 && strategicRangeSegments < MAX_STRATEGIC_RANGE_SEGMENTS; segment += 1) {
        const angle = segment / 48 * Math.PI * 2;
        const current = normal.clone().multiplyScalar(Math.cos(angularRadius))
          .add(basisA.clone().multiplyScalar(Math.sin(angularRadius) * Math.cos(angle)))
          .add(basisB.clone().multiplyScalar(Math.sin(angularRadius) * Math.sin(angle)))
          .normalize().multiplyScalar(GLOBE_RADIUS + 0.036);
        const offset = strategicRangeSegments * 6;
        this.strategicRangePositions[offset] = previous.x;
        this.strategicRangePositions[offset + 1] = previous.y;
        this.strategicRangePositions[offset + 2] = previous.z;
        this.strategicRangePositions[offset + 3] = current.x;
        this.strategicRangePositions[offset + 4] = current.y;
        this.strategicRangePositions[offset + 5] = current.z;
        strategicRangeSegments += 1;
        previous = current;
      }
    }
    for (const [key, batch] of this.buildingBatches) {
      batch.count = counts.get(key) ?? 0;
      batch.instanceMatrix.needsUpdate = true;
    }
    this.buildingLevelBands.count = levelBandCount;
    this.buildingLevelBands.instanceMatrix.needsUpdate = true;
    this.strategicMarkers.count = strategicMarkerCount;
    this.strategicMarkers.instanceMatrix.needsUpdate = true;
    this.strategicRanges.geometry.setDrawRange(0, strategicRangeSegments * 2);
    (this.strategicRanges.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    this.fortressRanges.geometry.setDrawRange(0, fortressRangeSegments * 2);
    (this.fortressRanges.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateMissiles(missiles: Missile[]): void {
    const signature = missiles.map((missile) => `${missile.id}:${missile.launchTick}:${missile.impactTick}:${missile.resolved}:${missile.interceptedTick ?? 0}`).join("|") + `:${Math.floor(this.simulation.tick / 2)}`;
    if (signature === this.lastMissileSignature) return;
    this.lastMissileSignature = signature;
    const counts: Record<MissileVisual, number> = { atomic: 0, hydrogen: 0, mirv: 0, warhead: 0, interceptor: 0, airburst: 0 };
    let routeSegments = 0;
    for (const missile of missiles) {
      if (missile.resolved) continue;
      const start = surfaceVector(missile.sourceCell, this.world, GLOBE_RADIUS + 0.04);
      if (this.simulation.tick < missile.launchTick) {
        const armed = this.missileBatches.get(missile.kind)!;
        this.setInstanceTransform(armed, counts[missile.kind], start, start.clone().normalize(), 0.78);
        counts[missile.kind] += 1;
        continue;
      }
      const temporary = { ...missile };
        let previous = missilePosition({ ...temporary, launchTick: 0, impactTick: 32 }, 0, this.world, missiles);
      for (let i = 0; i <= 32; i += 1) {
        temporary.launchTick = 0;
        temporary.impactTick = 32;
          const current = missilePosition(temporary, i, this.world, missiles);
        if (i > 0 && routeSegments < MAX_ROUTE_SEGMENTS) {
          const offset = routeSegments * 6;
          this.missileRoutePositions[offset] = previous.x;
          this.missileRoutePositions[offset + 1] = previous.y;
          this.missileRoutePositions[offset + 2] = previous.z;
          this.missileRoutePositions[offset + 3] = current.x;
          this.missileRoutePositions[offset + 4] = current.y;
          this.missileRoutePositions[offset + 5] = current.z;
          routeSegments += 1;
        }
        previous = current;
      }
      const key = missile.kind;
      const projectile = this.missileBatches.get(key)!;
      const position = missilePosition(missile, Math.min(this.simulation.tick, missile.interceptedTick ?? this.simulation.tick), this.world, missiles);
      this.setInstanceTransform(projectile, counts[key], position, position.clone().normalize(), 1);
      counts[key] += 1;
      if (missile.kind !== "interceptor" && missile.interceptedTick !== undefined) {
        const airburst = this.missileBatches.get("airburst")!;
        const progress = THREE.MathUtils.clamp((this.simulation.tick - missile.interceptedTick) / 10, 0, 1);
        this.setInstanceTransform(airburst, counts.airburst, position, position.clone().normalize(), 0.65 + Math.sin(progress * Math.PI) * 2.1);
        counts.airburst += 1;
      }
    }
    for (const [key, batch] of this.missileBatches) {
      batch.count = Math.min(counts[key], MAX_MISSILE_INSTANCES);
      batch.instanceMatrix.needsUpdate = true;
    }
    this.missileRoutes.geometry.setDrawRange(0, routeSegments * 2);
    (this.missileRoutes.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateShips(expeditions: NavalExpedition[], tradeShips: TradeShip[], warships: Warship[]): void {
    const signature = [
      ...expeditions.map((expedition) => `f${expedition.id}:${expedition.launchTick}:${expedition.arrivalTick}:${expedition.retreating}`),
      ...tradeShips.map((ship) => `t${ship.id}:${ship.launchTick}:${ship.arrivalTick}`),
      ...warships.map((ship) => `w${ship.id}:${Math.round(ship.health)}:${ship.state}:${ship.targetId ?? 0}:${ship.sourceCell ?? 0}:${ship.targetCell ?? 0}:${ship.moveArrivalTick ?? 0}`),
    ].join("|") + `:${Math.floor(this.simulation.tick / 2)}`;
    if (signature === this.lastShipSignature) return;
    this.lastShipSignature = signature;
    const counts = { fleet: 0, trade: 0, warship: 0, pulse: 0 };
    let routeSegments = 0;
    for (const expedition of expeditions) {
      const denominator = Math.max(1, expedition.arrivalTick - expedition.launchTick);
      const outboundProgress = THREE.MathUtils.clamp((this.simulation.tick - expedition.launchTick) / denominator, 0, 1);
      const returnProgress = expedition.retreating
        ? THREE.MathUtils.clamp((this.simulation.tick - expedition.retreatStartTick) / Math.max(1, expedition.retreatArrivalTick - expedition.retreatStartTick), 0, 1)
        : 0;
      const progress = expedition.retreating ? expedition.retreatStartProgress * (1 - returnProgress) : outboundProgress;
      const routeIsRelevant = expedition.owner === this.simulation.playerId || this.simulation.owner[expedition.targetCell] === this.simulation.playerId;
      const positionOnRoute = (amount: number, radius: number): THREE.Vector3 => expedition.routeCells?.length
        ? routePathPosition(expedition.routeCells, amount, this.world, radius)
        : routePosition(expedition.sourceCell, expedition.targetCell, amount, this.world, radius);
      if (routeIsRelevant) {
        let previous = positionOnRoute(0, GLOBE_RADIUS + 0.022);
        for (let step = 1; step <= 24 && routeSegments < MAX_ROUTE_SEGMENTS; step += 1) {
          const current = positionOnRoute(step / 24, GLOBE_RADIUS + 0.022);
          const offset = routeSegments * 6;
          this.shipRoutePositions[offset] = previous.x;
          this.shipRoutePositions[offset + 1] = previous.y;
          this.shipRoutePositions[offset + 2] = previous.z;
          this.shipRoutePositions[offset + 3] = current.x;
          this.shipRoutePositions[offset + 4] = current.y;
          this.shipRoutePositions[offset + 5] = current.z;
          routeSegments += 1;
          previous = current;
        }
      }
      const fleetBatch = this.shipBatches.get("fleet")!;
      // One persistent landing craft represents each committed expedition.
      // The former three overlapping hulls hid the transport on short routes.
      for (let vessel = 0; vessel < 1; vessel += 1) {
        const vesselProgress = THREE.MathUtils.clamp(progress + vessel * 0.025, 0, 1);
        const position = positionOnRoute(vesselProgress, GLOBE_RADIUS + 0.018);
        this.surfaceNormal.copy(position).normalize();
        const riverScale = expedition.routeKind === "river" ? 0.7 : 1;
        const heading = this.routeHeading(expedition.routeCells, vesselProgress, expedition.sourceCell, expedition.targetCell);
        if (expedition.retreating) heading.negate();
        this.setShipTransform(fleetBatch, counts.fleet, position, heading, (vessel === 0 ? 1.08 : 0.9) * riverScale);
        counts.fleet += 1;
      }
    }
    const tradeBatch = this.shipBatches.get("trade")!;
    for (const trade of tradeShips) {
      const progress = THREE.MathUtils.clamp((this.simulation.tick - trade.launchTick) / Math.max(1, trade.arrivalTick - trade.launchTick), 0, 1);
      const position = trade.routeCells?.length
        ? routePathPosition(trade.routeCells, progress, this.world, GLOBE_RADIUS + 0.018)
        : routePosition(trade.sourceCell, trade.targetCell, progress, this.world, GLOBE_RADIUS + 0.018);
      this.surfaceNormal.copy(position).normalize();
      this.setShipTransform(tradeBatch, counts.trade, position, this.routeHeading(trade.routeCells, progress, trade.sourceCell, trade.targetCell), 1);
      counts.trade += 1;
    }
    const warshipBatch = this.shipBatches.get("warship")!;
    const pulseBatch = this.shipBatches.get("pulse")!;
    for (const warship of warships) {
      if (!warship.active) continue;
      const position = this.currentWarshipPosition(warship);
      this.surfaceNormal.copy(position).normalize();
      const progress = THREE.MathUtils.clamp((this.simulation.tick - (warship.moveStartTick ?? 0)) / Math.max(1, (warship.moveArrivalTick ?? 1) - (warship.moveStartTick ?? 0)), 0, 1);
      this.setShipTransform(warshipBatch, counts.warship, position, this.routeHeading(warship.routeCells, progress, warship.sourceCell ?? warship.cell, warship.targetCell ?? warship.cell), 1);
      counts.warship += 1;
      if (warship.state === "engaging") {
        this.transformPosition.copy(position).multiplyScalar(1.004);
        this.setInstanceTransform(pulseBatch, counts.pulse, this.transformPosition, this.surfaceNormal, 1);
        counts.pulse += 1;
      }
    }
    for (const [key, batch] of this.shipBatches) {
      batch.count = Math.min(counts[key], MAX_SHIP_INSTANCES);
      batch.instanceMatrix.needsUpdate = true;
    }
    this.shipRoutes.geometry.setDrawRange(0, routeSegments * 2);
    (this.shipRoutes.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateLabels(nations: Nation[]): void {
    const cameraDirection = this.camera.position.clone().normalize();
    const labelLimit = this.camera.position.length() > 8 ? 24 : 16;
    const visibleNations = nations
      .filter((nation) => nation.alive && nation.capital >= 0 && (nation.kind !== "tribe" || nation.id === this.simulation.selectedNation))
      .map((nation) => {
        const position = surfaceVector(nation.capital, this.world, GLOBE_RADIUS + 0.07);
        const facing = position.clone().normalize().dot(cameraDirection);
        const forced = nation.id === this.simulation.playerId || nation.id === this.simulation.selectedNation;
        return { nation, position, facing, priority: (forced ? 10 : 0) + facing + Math.log2(Math.max(1, nation.land)) * 0.015 };
      })
      .filter((item) => item.facing > 0.04)
      .sort((a, b) => b.priority - a.priority)
      .slice(0, labelLimit);
    const signature = visibleNations.map(({ nation }) => `${nation.id}:${nation.name}:${nation.emblem}:${nation.color}:${nation.kind}:${this.simulation.nations[this.simulation.playerId - 1]?.allies.includes(nation.id)}`).join("|");
    if (signature !== this.lastLabelSignature) {
      this.lastLabelSignature = signature;
      for (const { nation } of visibleNations) {
        let label = this.labels.get(nation.id);
        if (!label) {
          label = document.createElement("div");
          label.className = `nation-label ${nation.kind}`;
          this.labelLayer.appendChild(label);
          this.labels.set(nation.id, label);
        }
        const allied = this.simulation.nations[this.simulation.playerId - 1]?.allies.includes(nation.id);
        const flag = document.createElement("span");
        flag.className = "label-flag-backdrop";
        flag.textContent = nation.emblem;
        const name = document.createElement("span");
        name.textContent = nation.name;
        label.replaceChildren(flag, name);
        if (allied) {
          const heart = document.createElement("span");
          heart.className = "alliance-heart"; heart.title = "Allied nation"; heart.textContent = "♥";
          label.appendChild(heart);
        }
        label.style.setProperty("--nation-color", nation.color);
      }
      const visibleIds = new Set(visibleNations.map(({ nation }) => nation.id));
      for (const [id, label] of this.labels) if (!visibleIds.has(id)) {
        label.remove();
        this.labels.delete(id);
      }
    }
    for (const { nation, position } of visibleNations) {
      const label = this.labels.get(nation.id)!;
      const projected = position.clone().project(this.camera);
      const x = (projected.x * 0.5 + 0.5) * this.host.clientWidth;
      const y = (-projected.y * 0.5 + 0.5) * this.host.clientHeight;
      label.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
      label.style.display = projected.z < 1 ? "flex" : "none";
    }
  }

  private updateAttackLabels(attacks: AttackFront[], nations: Nation[]): void {
    const visible = attacks.filter((attack) => attack.attacker === this.simulation.playerId || attack.defender === this.simulation.playerId);
    for (const attack of visible) {
      let label = this.attackLabels.get(attack.id);
      if (!label) {
        label = document.createElement("div");
        label.className = "attack-troop-label";
        label.dataset.action = "select-attack";
        this.labelLayer.appendChild(label);
        this.attackLabels.set(attack.id, label);
      }
      const incoming = attack.defender === this.simulation.playerId;
      const mutual = this.mutualFrontIds.has(attack.id);
      label.classList.toggle("incoming", incoming);
      label.classList.toggle("advancing", this.simulation.tick - (attack.lastCaptureTick ?? 0) <= 3);
      const attacker = nations[attack.attacker - 1];
      label.dataset.attackId = String(attack.id);
      label.dataset.cell = String(attack.frontCell);
      label.textContent = `${mutual ? "⇄ " : ""}${incoming ? "▼" : "▲"} ${Math.max(0, Math.round(attack.troops)).toLocaleString()}${(attack.defendingTroops ?? 0) > 0 ? ` · ◇ ${Math.round(attack.defendingTroops ?? 0).toLocaleString()}` : ""}`;
      label.title = (mutual ? "Mutual battle · both nation colors interwoven at the border. " : "") + (incoming ? `Select ${attacker?.name ?? "nation"} attack to defend` : `${attacker?.name ?? "Nation"} committed population`);
      const point = this.screenPositionForCell(attack.frontCell);
      label.style.transform = `translate(-50%, -50%) translate(${point.x}px, ${point.y}px)`;
      label.style.display = point.visible ? "block" : "none";
    }
    for (const [id, label] of this.attackLabels) if (!visible.some((attack) => attack.id === id)) {
      label.remove();
      this.attackLabels.delete(id);
    }
  }

  private updateAdvanceMarkers(time: number, summary: GameSummary): void {
    let count = 0;
    const cameraNormal = this.camera.position.clone().normalize();
    const color = new THREE.Color();
    for (const front of summary.attacks) {
      if (!front.active || front.retreating || count >= 126) continue;
      if (front.attacker !== summary.playerId && front.defender !== summary.playerId) continue;
      const start = surfaceVector(front.frontCell, this.world, this.terrainRadius(front.frontCell) + 0.008);
      if (start.clone().normalize().dot(cameraNormal) < 0.1) continue;
      const destination = front.frontierCells?.[front.frontierHead ?? 0] ?? front.targetCell;
      const heading = surfaceVector(destination, this.world, 1).sub(start.clone().normalize());
      color.set(summary.nations[front.attacker - 1]?.color ?? "#ffffff").lerp(new THREE.Color(0xffffff), 0.38);
      // One fixed, tiny instanced mesh for all visible advances, no particles,
      // textures, lights, post-processing, or per-capture object allocation.
      const motion = this.reducedMotion || summary.paused ? 0.5 : (time * 1.8 + front.id * 0.31) % 1;
      for (let i = 0; i < 2; i++) {
        const position = start.clone().addScaledVector(heading.clone().normalize(), (motion + i - 0.5) * 0.014);
        this.setShipTransform(this.advanceMarkers, count, position, heading, 0.72 + motion * 0.16);
        this.advanceMarkers.setColorAt(count++, color);
      }
    }
    this.advanceMarkers.count = count;
    this.advanceMarkers.visible = this.ownershipVisible && count > 0;
    this.advanceMarkers.instanceMatrix.needsUpdate = true;
    if (this.advanceMarkers.instanceColor) this.advanceMarkers.instanceColor.needsUpdate = true;
  }

  private loadCloseDetailImage(west: number, south: number, east: number, north: number): Promise<HTMLImageElement> {
    const key = `${west}:${south}:${east}:${north}`;
    const cached = this.closeDetailCache.get(key);
    if (cached) {
      this.closeDetailCache.delete(key);
      this.closeDetailCache.set(key, cached);
      return Promise.resolve(cached);
    }
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.decoding = "async";
      image.onload = () => {
        this.closeDetailCache.set(key, image);
        // Regional exports are large, so retain only the two most recent
        // views. The current canvas remains valid after an image is evicted.
        while (this.closeDetailCache.size > 2) {
          const oldest = this.closeDetailCache.keys().next().value as string | undefined;
          if (!oldest) break;
          this.closeDetailCache.delete(oldest);
        }
        resolve(image);
      };
      image.onerror = () => reject(new Error(`Close-detail imagery ${key} could not be loaded`));
      const parameters = new URLSearchParams({
        bbox: `${west},${south},${east},${north}`,
        bboxSR: "4326",
        size: `${CLOSE_DETAIL_SIZE},${CLOSE_DETAIL_SIZE}`,
        imageSR: "4326",
        format: "jpg",
        f: "image",
      });
      image.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?${parameters}`;
    });
  }

  private updateCloseDetailMosaic(): void {
    const distance = this.camera.position.length();
    if (distance > 3.92) return;
    const direction = this.camera.position.clone().normalize();
    const lon = Math.atan2(direction.x, direction.z) * 180 / Math.PI;
    const lat = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1)) * 180 / Math.PI;
    const half = CLOSE_DETAIL_DEGREES / 2;
    const quantize = CLOSE_DETAIL_DEGREES / 8;
    const centerLon = Math.round(lon / quantize) * quantize;
    const centerLat = THREE.MathUtils.clamp(Math.round(lat / quantize) * quantize, -90 + half, 90 - half);
    const west = centerLon - half;
    const east = centerLon + half;
    const south = centerLat - half;
    const north = centerLat + half;
    const key = `${west}:${south}:${east}:${north}`;
    if (key === this.closeDetailKey || key === this.closeDetailPendingKey) return;

    this.closeDetailPendingKey = key;
    const requestId = ++this.closeDetailRequestId;
    void this.loadCloseDetailImage(west, south, east, north).then((image) => {
      if (requestId !== this.closeDetailRequestId) return;
      const context = this.closeDetailCanvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("Unable to prepare the close-detail globe mosaic");
      context.drawImage(image, 0, 0, CLOSE_DETAIL_SIZE, CLOSE_DETAIL_SIZE);
      this.closeDetailTexture.needsUpdate = true;
      const uniforms = (this.globe.material as THREE.ShaderMaterial).uniforms;
      uniforms.closeDetailCenter.value.set(
        THREE.MathUtils.euclideanModulo((centerLon + 180) / 360, 1),
        (centerLat + 90) / 180,
      );
      uniforms.closeDetailReady.value = 1;
      this.closeDetailKey = key;
      this.closeDetailPendingKey = "";
      this.closeDetailLoadedTiles = 1;
      this.closeDetailFailed = false;
    }).catch(() => {
      if (requestId !== this.closeDetailRequestId) return;
      this.closeDetailPendingKey = "";
      this.closeDetailLoadedTiles = 0;
      this.closeDetailFailed = true;
      // Keep the 16K planet texture active as the graceful offline fallback.
    });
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
    this.updateCloseDetailMosaic();
    const globeUniforms = (this.globe.material as THREE.ShaderMaterial).uniforms;
    globeUniforms.time.value = timeSeconds;
    globeUniforms.cameraDistance.value = this.camera.position.length();
    this.updateSpawnMarker(summary.mode === "spawn" ? this.simulation.reservedCell : -1, timeSeconds);
    this.updateMutualBattles(summary.attacks, summary.nations);
    this.updateAdvanceMarkers(timeSeconds, summary);
    if (this.lastEntitySummary !== summary) {
      this.lastEntitySummary = summary;
      this.updateBuildings(summary.buildings);
      this.updateMissiles(summary.missiles);
      this.updateShips(summary.navalExpeditions, summary.tradeShips, summary.warships);
    }
    if (timeSeconds - this.lastLabelUpdateSeconds >= LABEL_UPDATE_SECONDS) {
      this.lastLabelUpdateSeconds = timeSeconds;
      this.updateLabels(summary.nations);
      this.updateAttackLabels(summary.attacks, summary.nations);
    }
    this.renderer.render(this.scene, this.camera);
  }

  performanceProfile() {
    return {
      pixelRatio: this.renderer.getPixelRatio(),
      ownershipTextureUploads: this.ownershipTextureUploads,
      ownershipTexture: `${this.ownerTextureWidth}x${this.ownerTextureHeight}`,
      terrainModeTexture: `${Math.min(2048, this.world.visualWidth ?? this.world.width)}x${Math.min(1024, this.world.visualHeight ?? this.world.height)}`,
      satelliteTexture: "8192x4096 RGBA unified satellite and strategic atlas",
      highDetailTexture: this.highDetailTextureLoaded ? "16384x8192 GPU-compressed KTX2" : "8192x4096 fallback",
      streamedCloseDetail: "Esri World Imagery regional export (2048x2048, 14-degree close view)",
      streamedCloseTiles: this.closeDetailLoadedTiles,
      // A previously loaded region remains usable as a fallback, but it must
      // not report ready while the camera's newly requested region is still
      // loading. Visual tests and the UI can now wait for the correct view.
      streamedCloseState: this.closeDetailPendingKey ? "loading" : this.closeDetailKey ? "ready" : this.closeDetailFailed ? "fallback" : "idle",
      globeSegments: this.globeSegments,
      earthTexture: `${this.world.visualWidth ?? this.world.width}x${this.world.visualHeight ?? this.world.height}`,
      packedElevation: true,
      performanceMode: this.performanceMode,
      targetFps: this.targetFps,
      advanceMarkers: this.advanceMarkers.visible ? this.advanceMarkers.count : 0,
      reducedMotion: this.reducedMotion,
      drawCalls: this.renderer.info.render.calls,
      geometries: this.renderer.info.memory.geometries,
      shadowMapsEnabled: this.renderer.shadowMap.enabled,
      viewDependentSurfaceLighting: false,
      atmosphereShell: false,
      modelStyle: "original vertex-colored architecture and route-aligned naval models",
      mutualBattleZones: this.mutualBattleCount,
      mutualBattleCells: this.battleCells.size,
    };
  }

  targetFramesPerSecond(): number {
    return this.targetFps;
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
    const damping = this.controls.enableDamping;
    // Drain any queued drag inertia before positioning the camera. Without
    // this, the next OrbitControls update could slide a focused attack away
    // from the exact center of the screen.
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.target.set(0, 0, 0);
    this.camera.position.copy(normal.multiplyScalar(targetDistance));
    this.camera.lookAt(0, 0, 0);
    this.controls.update();
    this.controls.enableDamping = damping;
  }

  setOwnershipVisible(visible: boolean): void {
    this.ownershipVisible = visible;
    const uniforms = (this.globe.material as THREE.ShaderMaterial).uniforms;
    uniforms.showOwnership.value = visible ? 1 : 0;
    uniforms.terrainMode.value = visible ? 0 : 1;
    this.strategicMarkers.visible = !visible;
    this.strategicRanges.visible = !visible;
    this.fortressRanges.visible = !visible;
    this.lastStructureSignature = "";
  }

  toggleOwnership(): boolean {
    this.setOwnershipVisible(!this.ownershipVisible);
    return this.ownershipVisible;
  }

  isOwnershipVisible(): boolean {
    return this.ownershipVisible;
  }

  screenPositionForCell(cell: number): { x: number; y: number; visible: boolean } {
    const position = surfaceVector(cell, this.world, this.terrainRadius(cell) + 0.02);
    const facing = position.clone().normalize().dot(this.camera.position.clone().normalize());
    const projected = position.project(this.camera);
    return {
      x: (projected.x * 0.5 + 0.5) * this.host.clientWidth,
      y: (-projected.y * 0.5 + 0.5) * this.host.clientHeight,
      visible: facing > 0.04 && projected.z < 1,
    };
  }

  screenPositionForWarship(id: number): { x: number; y: number; visible: boolean } | undefined {
    const warship = this.simulation.warships.find((ship) => ship.id === id && ship.active);
    if (!warship) return undefined;
    const position = this.currentWarshipPosition(warship);
    const facing = position.clone().normalize().dot(this.camera.position.clone().normalize());
    const projected = position.clone().project(this.camera);
    return {
      x: (projected.x * 0.5 + 0.5) * this.host.clientWidth,
      y: (-projected.y * 0.5 + 0.5) * this.host.clientHeight,
      visible: facing > 0.02 && projected.z < 1,
    };
  }
}
