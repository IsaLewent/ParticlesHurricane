import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GPUComputationRenderer } from "three/addons/misc/GPUComputationRenderer.js";
import { Pane } from "tweakpane";
import Stats from "stats.js";
import gsap from "gsap";

import vertexShader from "./shaders/render/vertexShader.glsl";
import fragmentShader from "./shaders/render/fragmentShader.glsl";
import gpgpuParticlesFragmentShader from "./shaders/gpgpu/particles.glsl";
import { createInFunnelLightning } from "./lightning.js";

function lerp(a, b, t) {
    return a + (b - a) * t;
}

//? Debug Modu Kontrolü (Yalnızca URL sonunda #debug varken aktif olur: örn. http://localhost:5173/#debug)
let isDebugMode = false;
let debugInitialized = false;
let statsFps = null;
let statsMs = null;
let pane = null;

function checkDebugHash() {
    return window.location.hash.toLowerCase() === "#debug";
}

//? Canvas & Scene
const canvas = document.querySelector("canvas.webgl");
const scene = new THREE.Scene();

const sizes = {
    width: window.innerWidth,
    height: window.innerHeight,
};

//? Camera
const camera = new THREE.PerspectiveCamera(75, sizes.width / sizes.height, 0.1, 1000);
const finalCameraPos = new THREE.Vector3(0.24, 2.65, 3.45);
const finalTargetPos = new THREE.Vector3(0.0, 1.35, 0.0);
camera.position.copy(finalCameraPos);
scene.add(camera);

//? Optimize Edilmiş WebGLRenderer
const renderer = new THREE.WebGLRenderer({
    canvas: canvas,
    antialias: false,
    stencil: false,
    depth: true,
    powerPreference: "high-performance",
});

const perfConfig = {
    gpgpuSize: 128, // Standart - 16K (128x128)
    curlOctaves: 1, // 1 Oktav (Optimize / Hızlı)
    maxPixelRatio: 1.0, // 1.0x (Maks FPS)
    maxPointSize: 64.0,
    showStatsOverlay: true,
};

const perfTelemetry = {
    particlesText: "16.384 (128x128)",
    gpuTimeText: "Ölçülüyor...",
    drawCallsText: "1",
};

const getEffectivePixelRatio = () => Math.min(window.devicePixelRatio, perfConfig.maxPixelRatio);

renderer.setSize(sizes.width, sizes.height);
renderer.setPixelRatio(getEffectivePixelRatio());
renderer.setClearColor(0x000000, 1.0);
renderer.info.autoReset = false;

//? WebGL2 Donanımsal GPU Zamanlayıcı (Yalnızca #debug modunda çalışır)
const gl = renderer.getContext();
const timerExt = renderer.capabilities.isWebGL2
    ? gl.getExtension("EXT_disjoint_timer_query_webgl2")
    : null;
const gpuQueries = [];
let activeGpuQuery = null;
let smoothedGpuMs = 0;

if (!timerExt) {
    perfTelemetry.gpuTimeText = "Tarayıcı Kısıtlı (Stats.js aktif)";
}

function beginGpuTimer() {
    if (!timerExt || activeGpuQuery) return;
    activeGpuQuery = gl.createQuery();
    if (activeGpuQuery) {
        gl.beginQuery(timerExt.TIME_ELAPSED_EXT, activeGpuQuery);
    }
}

function endGpuTimer() {
    if (!timerExt || !activeGpuQuery) return;
    gl.endQuery(timerExt.TIME_ELAPSED_EXT);
    gpuQueries.push(activeGpuQuery);
    activeGpuQuery = null;

    while (gpuQueries.length > 0) {
        const q = gpuQueries[0];
        const available = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);
        const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);

        if (available) {
            gpuQueries.shift();
            if (!disjoint) {
                const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
                const ms = ns / 1e6;
                smoothedGpuMs = smoothedGpuMs === 0 ? ms : lerp(smoothedGpuMs, ms, 0.12);
                perfTelemetry.gpuTimeText = `${smoothedGpuMs.toFixed(2)} ms`;
            }
            gl.deleteQuery(q);
        } else {
            break;
        }
    }
}

//? Zemin Referans Izgarası
const groundGrid = new THREE.GridHelper(8, 24, 0x38bdf8, 0x64748b);
groundGrid.visible = false;
groundGrid.position.y = 0.0;
groundGrid.renderOrder = -1;
groundGrid.material.transparent = true;
groundGrid.material.opacity = 0.72;
groundGrid.material.depthWrite = false;
scene.add(groundGrid);

/**
 * Merkezi Simülasyon Parametreleri (Kullanıcının güncellediği ayarlar)
 */
const initShapeConstants = {
    maxHeight: 10.05,
    minRadius: 0.4,
    maxRadius: 100.0,
    innerFactor: 1.15,
};

const simParams = {
    uMinRadius: 0.09,
    uMaxRadius: 10.05,
    uMaxHeight: 10.2,
    innerFactor: 1.15,
    noiseFreq: 1.125,
    noiseStrength: 0.15,
    uRotationSpeed: 0.77,
    uTimeStrength: 1.0,

    // Alt Boru Zemin Gezinme
    uWanderRadius: 1.23,
    uWanderSpeed: 1.21,
    uBendPower: 5.0,
    uWhipLag: 3.9,
    uUpdraftSpeed: 0.85,
    uDebrisFlare: 0.0,

    // Hız, Spawn İvmesi, Tepe Dağılımı ve İç Boşluk
    uTopSlowdown: 0.36,
    uRandomSpeedVar: 0.65,
    uSpawnBurst: 2.15,
    uTopHeightJitter: 0.39,
    uInnerHollow: 0.55,
    uShellThickness: 0.74,

    // Görünüm
    uSize: 3.9,
    uColorMode: 1,
};

const interactionState = {
    mouseControl: false,
    showGrid: false,
};

const currentGroundTarget = new THREE.Vector2(0, 0);
const prevGroundTarget = new THREE.Vector2(0, 0);

/**
 * Hortum İçi Prosedürel Şimşek Sistemi (Bulutsuz, %100 huni içi)
 */
const lightning = createInFunnelLightning(scene, simParams);

/**
 * Parçacık Materyali (GPGPU yeniden boyutlandırılsa bile korunur)
 */
const material = new THREE.ShaderMaterial({
    vertexShader: vertexShader,
    fragmentShader: fragmentShader,
    uniforms: {
        texturePosition: { value: null },
        uSize: new THREE.Uniform(simParams.uSize),
        uTime: { value: 0.0 },
        uPixelRatio: { value: getEffectivePixelRatio() },
        uMaxHeight: { value: simParams.uMaxHeight },
        uTopHeightJitter: { value: simParams.uTopHeightJitter },
        uColorMode: { value: simParams.uColorMode },
        uIntroProgress: { value: 0.0 },
        uMaxPointSize: { value: perfConfig.maxPointSize },
        uLightningFlash: { value: 0.0 },
        uFlashFalloff: { value: lightning.config.innerGlowFalloff },
        uLightningColor: { value: lightning.boltColorObj },
        uFlashPosA: { value: lightning.worldFlashA },
        uFlashPosB: { value: lightning.worldFlashB },
        uFlashPosC: { value: lightning.worldFlashC },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
});

/**
 * Dinamik GPGPU & Geometri Kurulumu
 */
let gpuCompute = null;
let positionVariable = null;
let gpgpuUniforms = null;
let geometry = null;
let points = null;
let warmupFramesRemaining = 2;

function initGPGPU(size) {
    if (gpuCompute) {
        gpuCompute.dispose();
    }
    if (geometry) {
        geometry.dispose();
    }
    if (points) {
        scene.remove(points);
    }

    gpuCompute = new GPUComputationRenderer(size, size, renderer);

    const positionTexture = gpuCompute.createTexture();
    const data = positionTexture.image.data;
    const particleCount = size * size;
    const aRandomHeight = new Float32Array(particleCount);

    const { maxHeight, minRadius, maxRadius } = initShapeConstants;

    for (let idx = 0; idx < particleCount; idx++) {
        const i = idx * 4;
        const rndTop = Math.random();
        const particleMaxH = maxHeight * (0.75 + rndTop * 0.55);
        const y = Math.pow(Math.random(), 1.15) * particleMaxH;
        const heightProgress = Math.min(1.0, y / maxHeight);

        const outerRadius = lerp(minRadius, maxRadius, Math.pow(heightProgress, 2.2));
        const shellDepth = simParams.uInnerHollow + Math.random() * simParams.uShellThickness;
        const radius = outerRadius * shellDepth;
        const theta = Math.random() * Math.PI * 2.0;

        data[i + 0] = Math.cos(theta) * radius * 0.01;
        data[i + 1] = y * 0.3;
        data[i + 2] = Math.sin(theta) * radius * 0.01;
        data[i + 3] = Math.random() * 2.5 + 1.5;

        aRandomHeight[idx] = rndTop;
    }

    positionVariable = gpuCompute.addVariable(
        "texturePosition",
        gpgpuParticlesFragmentShader,
        positionTexture
    );
    gpuCompute.setVariableDependencies(positionVariable, [positionVariable]);

    gpgpuUniforms = positionVariable.material.uniforms;
    gpgpuUniforms.time = { value: 0.0 };
    gpgpuUniforms.delta = { value: 0.0 };
    gpgpuUniforms.uMinRadius = { value: simParams.uMinRadius };
    gpgpuUniforms.uMaxRadius = { value: simParams.uMaxRadius };
    gpgpuUniforms.uMaxHeight = { value: simParams.uMaxHeight };
    gpgpuUniforms.innerFactor = { value: simParams.innerFactor };
    gpgpuUniforms.noiseFreq = { value: simParams.noiseFreq };
    gpgpuUniforms.noiseStrength = { value: simParams.noiseStrength };
    gpgpuUniforms.uRotationSpeed = { value: simParams.uRotationSpeed };
    gpgpuUniforms.uTimeStrength = { value: simParams.uTimeStrength };
    gpgpuUniforms.uCurlOctaves = { value: perfConfig.curlOctaves };

    gpgpuUniforms.uWanderRadius = { value: simParams.uWanderRadius };
    gpgpuUniforms.uWanderSpeed = { value: simParams.uWanderSpeed };
    gpgpuUniforms.uBendPower = { value: simParams.uBendPower };
    gpgpuUniforms.uWhipLag = { value: simParams.uWhipLag };
    gpgpuUniforms.uUpdraftSpeed = { value: simParams.uUpdraftSpeed };
    gpgpuUniforms.uDebrisFlare = { value: simParams.uDebrisFlare };

    gpgpuUniforms.uCurrGroundTip = { value: new THREE.Vector2(0, 0) };
    gpgpuUniforms.uPrevGroundTip = { value: new THREE.Vector2(0, 0) };
    gpgpuUniforms.uCurrCloudSway = { value: new THREE.Vector2(0, 0) };
    gpgpuUniforms.uPrevCloudSway = { value: new THREE.Vector2(0, 0) };

    gpgpuUniforms.uTopSlowdown = { value: simParams.uTopSlowdown };
    gpgpuUniforms.uRandomSpeedVar = { value: simParams.uRandomSpeedVar };
    gpgpuUniforms.uSpawnBurst = { value: simParams.uSpawnBurst };
    gpgpuUniforms.uTopHeightJitter = { value: simParams.uTopHeightJitter };
    gpgpuUniforms.uInnerHollow = { value: simParams.uInnerHollow };
    gpgpuUniforms.uShellThickness = { value: simParams.uShellThickness };

    const err = gpuCompute.init();
    if (err !== null) {
        console.error(err);
    }

    positionTexture.dispose();

    geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(particleCount * 3);
    const referenceUVs = new Float32Array(particleCount * 2);
    const invSize = 1.0 / size;

    for (let i = 0; i < particleCount; i++) {
        const i2 = i * 2;
        referenceUVs[i2 + 0] = ((i % size) + 0.5) * invSize;
        referenceUVs[i2 + 1] = (Math.floor(i / size) + 0.5) * invSize;
    }

    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("referenceUV", new THREE.BufferAttribute(referenceUVs, 2));
    geometry.setAttribute("randomHeight", new THREE.BufferAttribute(aRandomHeight, 1));

    points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    scene.add(points);

    material.uniforms.texturePosition.value =
        gpuCompute.getCurrentRenderTarget(positionVariable).texture;

    perfTelemetry.particlesText = `${particleCount.toLocaleString("tr-TR")} (${size}x${size})`;
    warmupFramesRemaining = 2;
}

initGPGPU(perfConfig.gpgpuSize);

/**
 * Omurga Zemin Ucu ve Üst Salınım Hesabı (Karede 1 kez CPU'da çalışır)
 */
function computeSpineEndpoints(t, groundTarget, outGround, outCloud) {
    const wanderSpeed = simParams.uWanderSpeed;
    const wanderRadius = simParams.uWanderRadius;
    const useMouse = interactionState.mouseControl ? 1.0 : 0.0;
    const wt = t * wanderSpeed;

    const autoX = (Math.sin(wt * 0.83) * 0.65 + Math.cos(wt * 1.47 + 1.2) * 0.35) * wanderRadius;
    const autoZ = (Math.cos(wt * 0.67 + 0.5) * 0.65 + Math.sin(wt * 1.23 + 2.4) * 0.35) * wanderRadius;

    outGround.set(
        lerp(autoX, groundTarget.x, useMouse),
        lerp(autoZ, groundTarget.y, useMouse)
    );

    const cloudAmp = wanderRadius * 0.12;
    outCloud.set(
        Math.sin(wt * 0.25 + 1.7) * cloudAmp,
        Math.cos(wt * 0.21 + 0.4) * cloudAmp
    );
}

//? OrbitControls
const controls = new OrbitControls(camera, canvas);
controls.target.copy(finalTargetPos);
controls.enableDamping = true;
controls.dampingFactor = 0.05;

/**
 * GSAP Kamera Eğrisi (Camera Curve Path) ve Alttan Yukarıya Tornado Oluşum Animasyonu
 */
const cameraCurvePoints = [
    new THREE.Vector3(-3.1, 4.85, 0.55),
    new THREE.Vector3(-2.75, 2.55, 1.45),
    new THREE.Vector3(-1.85, 1.05, 2.45),
    new THREE.Vector3(-0.70, 1.45, 3.20),
    finalCameraPos.clone(),
];
const cameraCurve = new THREE.CatmullRomCurve3(cameraCurvePoints, false, "centripetal", 0.5);

const targetCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.0, 0.12, 0.0),
    new THREE.Vector3(-0.15, 0.55, 0.0),
    new THREE.Vector3(-0.05, 1.05, 0.0),
    finalTargetPos.clone(),
]);

const curveGeometry = new THREE.BufferGeometry().setFromPoints(cameraCurve.getPoints(80));
const curveMaterial = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.65 });
const cameraCurveLine = new THREE.Line(curveGeometry, curveMaterial);
cameraCurveLine.visible = false;
scene.add(cameraCurveLine);

const introState = {
    progress: 0.0,
    cameraT: 0.0,
    duration: 4.2,
    isPlaying: false,
    showCurvePath: false,
};

let activeTimeline = null;

function playIntroAnimation() {
    if (activeTimeline) {
        activeTimeline.kill();
    }

    introState.isPlaying = true;
    introState.progress = 0.0;
    introState.cameraT = 0.0;
    material.uniforms.uIntroProgress.value = 0.0;

    controls.enabled = false;

    cameraCurve.getPointAt(0.0, camera.position);
    targetCurve.getPointAt(0.0, controls.target);
    camera.lookAt(controls.target);

    activeTimeline = gsap.timeline({
        onComplete: () => {
            introState.isPlaying = false;
            controls.enabled = true;
        },
    });

    activeTimeline.to(
        introState,
        {
            cameraT: 1.0,
            duration: introState.duration,
            ease: "power2.inOut",
            onUpdate: () => {
                cameraCurve.getPointAt(introState.cameraT, camera.position);
                targetCurve.getPointAt(introState.cameraT, controls.target);
                camera.lookAt(controls.target);
            },
        },
        0
    );

    activeTimeline.to(
        material.uniforms.uIntroProgress,
        {
            value: 1.0,
            duration: introState.duration * 0.95,
            ease: "sine.inOut",
        },
        0.08
    );
}

/**
 * Debug UI Kurulumu (#debug hash ile tembel/lazy yüklenir; normal ziyaretçide 0 DOM/CPU yükü yaratır)
 */
function initDebugUI() {
    if (debugInitialized) return;
    debugInitialized = true;

    statsFps = new Stats();
    statsFps.showPanel(0);
    statsFps.dom.style.position = "fixed";
    statsFps.dom.style.top = "12px";
    statsFps.dom.style.left = "12px";
    statsFps.dom.style.zIndex = "100";
    document.body.appendChild(statsFps.dom);

    statsMs = new Stats();
    statsMs.showPanel(1);
    statsMs.dom.style.position = "fixed";
    statsMs.dom.style.top = "12px";
    statsMs.dom.style.left = "96px";
    statsMs.dom.style.zIndex = "100";
    document.body.appendChild(statsMs.dom);

    pane = new Pane({
        title: "Tornado GPGPU Ayarları",
        expanded: false,
    });

    const perfFolder = pane.addFolder({ title: "Performans & Kalite (Stats)", expanded: true });
    perfFolder.addBinding(perfTelemetry, "particlesText", { readonly: true, label: "Parçacık Sayısı" });
    perfFolder.addBinding(perfTelemetry, "gpuTimeText", { readonly: true, interval: 250, label: "GPU Süresi" });
    perfFolder.addBinding(perfTelemetry, "drawCallsText", { readonly: true, interval: 500, label: "Draw Calls" });

    perfFolder
        .addBinding(perfConfig, "gpgpuSize", {
            label: "GPGPU Kalitesi",
            options: {
                "Düşük - 4K (64x64)": 64,
                "Standart - 16K (128x128)": 128,
                "Yüksek - 36K (192x192)": 192,
                "Ultra - 65K (256x256)": 256,
            },
        })
        .on("change", (ev) => {
            initGPGPU(ev.value);
        });

    perfFolder
        .addBinding(perfConfig, "curlOctaves", {
            label: "Türbülans Oktavı",
            options: {
                "1 Oktav (Optimize / Hızlı)": 1,
                "2 Oktav (Yüksek Detay)": 2,
            },
        })
        .on("change", (ev) => {
            gpgpuUniforms.uCurlOctaves.value = ev.value;
        });

    perfFolder
        .addBinding(perfConfig, "maxPixelRatio", {
            label: "Maks. Pixel Ratio",
            options: {
                "1.0x (Maks FPS)": 1.0,
                "1.5x (Dengeli)": 1.5,
                "2.0x (Keskin)": 2.0,
            },
        })
        .on("change", (ev) => {
            const pr = Math.min(window.devicePixelRatio, ev.value);
            material.uniforms.uPixelRatio.value = pr;
            renderer.setPixelRatio(pr);
        });

    perfFolder
        .addBinding(perfConfig, "maxPointSize", {
            min: 16.0,
            max: 128.0,
            step: 4.0,
            label: "Overdraw Sınırı (px)",
        })
        .on("change", (ev) => {
            material.uniforms.uMaxPointSize.value = ev.value;
        });

    perfFolder.addBinding(perfConfig, "showStatsOverlay", { label: "Stats.js Panelleri" }).on("change", (ev) => {
        const display = ev.value && isDebugMode ? "block" : "none";
        statsFps.dom.style.display = display;
        statsMs.dom.style.display = display;
    });

    const introFolder = pane.addFolder({ title: "0. Giriş & Kamera Curve Animasyonu (GSAP)", expanded: false });
    introFolder.addBinding(introState, "duration", { min: 1.5, max: 10.0, step: 0.1, label: "Giriş Süresi (sn)" });
    introFolder.addBinding(material.uniforms.uIntroProgress, "value", { min: 0.0, max: 1.0, step: 0.01, label: "Oluşum (Alttan Üste)" });
    introFolder.addBinding(introState, "showCurvePath", { label: "Kamera Eğrisini Göster" }).on("change", (ev) => {
        cameraCurveLine.visible = ev.value;
    });
    introFolder.addButton({ title: "Giriş Animasyonunu Tekrar Oynat" }).on("click", () => {
        playIntroAnimation();
    });

    const hollowFolder = pane.addFolder({ title: "1. İç Boşluk (Göz) & Tepe Dağılımı", expanded: false });
    hollowFolder.addBinding(simParams, "uInnerHollow", { min: 0.0, max: 1.5, step: 0.01, label: "İç Boşluk Çapı" }).on("change", (ev) => {
        gpgpuUniforms.uInnerHollow.value = ev.value;
    });
    hollowFolder.addBinding(simParams, "uShellThickness", { min: 0.05, max: 1.2, step: 0.01, label: "Duvar Kalınlığı" }).on("change", (ev) => {
        gpgpuUniforms.uShellThickness.value = ev.value;
    });
    hollowFolder.addBinding(simParams, "uTopHeightJitter", { min: 0.0, max: 2.0, step: 0.01, label: "Tepe Rastgeleliği" }).on("change", (ev) => {
        gpgpuUniforms.uTopHeightJitter.value = ev.value;
        material.uniforms.uTopHeightJitter.value = ev.value;
    });

    const speedFolder = pane.addFolder({ title: "2. Hız, Yükseklik & Spawn İvmesi", expanded: false });
    speedFolder.addBinding(simParams, "uRotationSpeed", { min: 0.05, max: 2.5, step: 0.01, label: "Taban Dönüş Hızı" }).on("change", (ev) => {
        gpgpuUniforms.uRotationSpeed.value = ev.value;
    });
    speedFolder.addBinding(simParams, "uTopSlowdown", { min: 0.0, max: 0.92, step: 0.01, label: "Üst Yavaşlama" }).on("change", (ev) => {
        gpgpuUniforms.uTopSlowdown.value = ev.value;
    });
    speedFolder.addBinding(simParams, "uRandomSpeedVar", { min: 0.0, max: 1.0, step: 0.01, label: "Rastgele Hız Farkı" }).on("change", (ev) => {
        gpgpuUniforms.uRandomSpeedVar.value = ev.value;
    });
    speedFolder.addBinding(simParams, "uSpawnBurst", { min: 0.0, max: 3.5, step: 0.05, label: "Spawn Patlama Hızı" }).on("change", (ev) => {
        gpgpuUniforms.uSpawnBurst.value = ev.value;
    });
    speedFolder.addBinding(simParams, "uUpdraftSpeed", { min: 0.0, max: 4.0, step: 0.05, label: "Yukarı Vakum" }).on("change", (ev) => {
        gpgpuUniforms.uUpdraftSpeed.value = ev.value;
    });

    const groundFolder = pane.addFolder({ title: "3. Alt Boru Zemin Hareketi", expanded: false });
    groundFolder.addBinding(simParams, "uWanderRadius", { min: 0.0, max: 1.8, step: 0.01, label: "Zemin Gezinme Çapı" }).on("change", (ev) => {
        gpgpuUniforms.uWanderRadius.value = ev.value;
    });
    groundFolder.addBinding(simParams, "uWanderSpeed", { min: 0.0, max: 3.0, step: 0.01, label: "Gezinme Hızı" }).on("change", (ev) => {
        gpgpuUniforms.uWanderSpeed.value = ev.value;
    });
    groundFolder.addBinding(simParams, "uBendPower", { min: 1.0, max: 5.0, step: 0.05, label: "Boru Esneme Üssü" }).on("change", (ev) => {
        gpgpuUniforms.uBendPower.value = ev.value;
    });
    groundFolder.addBinding(simParams, "uWhipLag", { min: 0.0, max: 5.0, step: 0.05, label: "Kamçı Gecikmesi" }).on("change", (ev) => {
        gpgpuUniforms.uWhipLag.value = ev.value;
    });
    groundFolder.addBinding(simParams, "uDebrisFlare", { min: 0.0, max: 2.5, step: 0.05, label: "Zemin Enkaz Eteği" }).on("change", (ev) => {
        gpgpuUniforms.uDebrisFlare.value = ev.value;
    });

    const shapeFolder = pane.addFolder({ title: "4. Huni Boyutu & Görünüm", expanded: false });
    shapeFolder.addBinding(simParams, "uMinRadius", { min: 0.01, max: 1.5, step: 0.01, label: "Alt Boru Darlığı" }).on("change", (ev) => {
        gpgpuUniforms.uMinRadius.value = ev.value;
    });
    shapeFolder.addBinding(simParams, "uMaxRadius", { min: 2.0, max: 15.0, step: 0.05, label: "Üst Genişlik" }).on("change", (ev) => {
        gpgpuUniforms.uMaxRadius.value = ev.value;
    });
    shapeFolder.addBinding(simParams, "uMaxHeight", { min: 4.0, max: 15.0, step: 0.1, label: "Yükseklik" }).on("change", (ev) => {
        gpgpuUniforms.uMaxHeight.value = ev.value;
        material.uniforms.uMaxHeight.value = ev.value;
    });
    shapeFolder.addBinding(simParams, "noiseStrength", { min: 0.0, max: 1.0, step: 0.01, label: "Türbülans Gücü" }).on("change", (ev) => {
        gpgpuUniforms.noiseStrength.value = ev.value;
    });
    shapeFolder.addBinding(simParams, "uSize", { min: 1.0, max: 25.0, step: 0.1, label: "Parçacık Boyutu" }).on("change", (ev) => {
        material.uniforms.uSize.value = ev.value;
    });

    shapeFolder.addBinding(interactionState, "mouseControl", { label: "Fareyle Zeminde Sürükle" });
    shapeFolder.addBinding(interactionState, "showGrid", { label: "Zemin Izgarası" }).on("change", (ev) => {
        groundGrid.visible = ev.value;
    });
    shapeFolder
        .addBinding(simParams, "uColorMode", {
            label: "Renk Modu",
            options: {
                "Klasik Beyaz": 0,
                "Atmosferik Fırtına & Toz": 1,
            },
        })
        .on("change", (ev) => {
            material.uniforms.uColorMode.value = ev.value;
        });

    const lightningFolder = pane.addFolder({ title: "5. Hortum İçi Şimşek & Aydınlanma", expanded: false });
    lightningFolder.addBinding(lightning.config, "enabled", { label: "Şimşek Aktif" });
    lightningFolder.addBinding(lightning.config, "frequency", {
        min: 0.15,
        max: 4.0,
        step: 0.05,
        label: "Çakma Sıklığı",
    });
    lightningFolder.addBinding(lightning.config, "innerGlowStrength", {
        min: 0.0,
        max: 4.0,
        step: 0.05,
        label: "İç Aydınlanma Gücü",
    });
    lightningFolder
        .addBinding(lightning.config, "innerGlowFalloff", {
            min: 0.4,
            max: 8.0,
            step: 0.1,
            label: "Işık Yayılım Keskinliği",
        })
        .on("change", (ev) => {
            material.uniforms.uFlashFalloff.value = ev.value;
        });
    lightningFolder.addBinding(lightning.config, "boltWidth", {
        min: 0.015,
        max: 0.18,
        step: 0.005,
        label: "Şimşek Kalınlığı",
    });
    lightningFolder.addBinding(lightning.config, "branchCount", {
        min: 0,
        max: 5,
        step: 1,
        label: "İç Çatal Sayısı",
    });
    lightningFolder.addBinding(lightning.config, "helicalChance", {
        min: 0.0,
        max: 1.0,
        step: 0.05,
        label: "Sarmal Ark Oranı",
    });
    lightningFolder
        .addBinding(lightning.config, "color", {
            label: "Şimşek Rengi",
        })
        .on("change", (ev) => {
            lightning.setColor(ev.value);
        });
    lightningFolder.addButton({ title: "⚡ Şimdi Şimşek Çaktır" }).on("click", () => {
        lightning.config.enabled = true;
        lightning.triggerStrike(Math.max(0.45, material.uniforms.uIntroProgress.value));
        pane.refresh();
    });
}

function syncDebugModeFromHash() {
    isDebugMode = checkDebugHash();
    if (isDebugMode) {
        initDebugUI();
        pane.hidden = false;
        const showOverlay = perfConfig.showStatsOverlay ? "block" : "none";
        statsFps.dom.style.display = showOverlay;
        statsMs.dom.style.display = showOverlay;
    } else if (debugInitialized) {
        pane.hidden = true;
        statsFps.dom.style.display = "none";
        statsMs.dom.style.display = "none";
    }
}

syncDebugModeFromHash();
window.addEventListener("hashchange", syncDebugModeFromHash);

//? Fare ile Zemin Düzleminde (Y = 0) Alt Boruyu Yönlendirme
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const intersectPoint = new THREE.Vector3();

window.addEventListener(
    "pointermove",
    (event) => {
        if (!interactionState.mouseControl) return;
        pointer.x = (event.clientX / sizes.width) * 2 - 1;
        pointer.y = -(event.clientY / sizes.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        if (raycaster.ray.intersectPlane(groundPlane, intersectPoint)) {
            currentGroundTarget.set(
                THREE.MathUtils.clamp(intersectPoint.x, -2.2, 2.2),
                THREE.MathUtils.clamp(intersectPoint.z, -2.2, 2.2)
            );
        }
    },
    { passive: true }
);

//? Sekme Arka Plana Atıldığında Gereksiz GPU Yükünü Durdur
const clock = new THREE.Clock(false);
let previousTime = 0;

document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
        previousTime = clock.getElapsedTime();
        warmupFramesRemaining = 1;
    }
});

//? Animasyon Döngüsü
const tick = () => {
    window.requestAnimationFrame(tick);

    if (document.hidden) return;

    const measureStats = isDebugMode && warmupFramesRemaining === 0;
    if (warmupFramesRemaining > 0) {
        warmupFramesRemaining--;
    }

    if (measureStats) {
        statsFps.begin();
        statsMs.begin();
        beginGpuTimer();
    }

    renderer.info.reset();

    if (!introState.isPlaying) {
        controls.update();
    }

    const elapsedTime = clock.getElapsedTime();
    const deltaTime = Math.min(Math.max(elapsedTime - previousTime, 0.0), 0.1);
    previousTime = elapsedTime;

    computeSpineEndpoints(
        elapsedTime - deltaTime,
        prevGroundTarget,
        gpgpuUniforms.uPrevGroundTip.value,
        gpgpuUniforms.uPrevCloudSway.value
    );
    computeSpineEndpoints(
        elapsedTime,
        currentGroundTarget,
        gpgpuUniforms.uCurrGroundTip.value,
        gpgpuUniforms.uCurrCloudSway.value
    );
    prevGroundTarget.copy(currentGroundTarget);

    gpgpuUniforms.time.value = elapsedTime;
    gpgpuUniforms.delta.value = deltaTime;

    gpuCompute.compute();

    material.uniforms.texturePosition.value =
        gpuCompute.getCurrentRenderTarget(positionVariable).texture;
    material.uniforms.uTime.value = elapsedTime;

    material.uniforms.uLightningFlash.value = lightning.update(
        elapsedTime,
        deltaTime,
        gpgpuUniforms.uCurrGroundTip.value,
        gpgpuUniforms.uCurrCloudSway.value,
        material.uniforms.uIntroProgress.value
    );

    renderer.render(scene, camera);

    if (measureStats) {
        perfTelemetry.drawCallsText = `${renderer.info.render.calls}`;
        endGpuTimer();
        statsMs.end();
        statsFps.end();
    }
};

/**
 * İlk Ziyaretteki "0 - 414 ms" Soğuk Shader Derleme Sıçramasını Önleyen Paralel GPU Isıtma (Warm-Up)
 */
async function warmUpAndStart() {
    const prevGridVis = groundGrid.visible;
    const prevCurveVis = cameraCurveLine.visible;
    const prevBoltVis = lightning.mesh.visible;

    groundGrid.visible = true;
    cameraCurveLine.visible = true;
    lightning.mesh.visible = true;

    const gpgpuWarmupScene = new THREE.Scene();
    const gpgpuWarmupCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const gpgpuWarmupQuad = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        positionVariable.material
    );
    gpgpuWarmupScene.add(gpgpuWarmupQuad);

    await Promise.all([
        renderer.compileAsync(scene, camera),
        renderer.compileAsync(gpgpuWarmupScene, gpgpuWarmupCam),
    ]);

    gpgpuWarmupQuad.geometry.dispose();

    groundGrid.visible = prevGridVis;
    cameraCurveLine.visible = prevCurveVis;
    lightning.mesh.visible = prevBoltVis;

    gpgpuUniforms.delta.value = 0.0;
    gpuCompute.compute();
    material.uniforms.texturePosition.value =
        gpuCompute.getCurrentRenderTarget(positionVariable).texture;
    renderer.render(scene, camera);

    clock.start();
    previousTime = 0;
    playIntroAnimation();
    window.requestAnimationFrame(tick);
}

warmUpAndStart();

//! Ekran Boyutu Değişimi
window.addEventListener(
    "resize",
    () => {
        sizes.width = window.innerWidth;
        sizes.height = window.innerHeight;

        camera.aspect = sizes.width / sizes.height;
        camera.updateProjectionMatrix();

        const pixelRatio = getEffectivePixelRatio();
        material.uniforms.uPixelRatio.value = pixelRatio;

        renderer.setSize(sizes.width, sizes.height);
        renderer.setPixelRatio(pixelRatio);
    },
    { passive: true }
);
