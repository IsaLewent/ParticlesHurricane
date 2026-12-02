import * as THREE from "three";

const lightningVertexShader = /* glsl */ `
attribute vec3 aTangent;
attribute float aSide;
attribute float aWidth;
attribute float aProgress;
attribute float aHeight;
attribute float aBranchFade;

uniform float uTime;
uniform float uBoltWidth;
uniform float uWanderRadius;
uniform float uWanderSpeed;
uniform float uBendPower;
uniform float uWhipLag;
uniform vec2 uCurrGroundTip;
uniform vec2 uCurrCloudSway;

varying float vSide;
varying float vProgress;
varying float vBranchFade;

void main() {
    // Hortum omurgasını (C(h, t)) anlık takip et:
    // Fareyle sürüklense veya kamçı dalgası yapsa bile şimşek hortumun içinden asla dışarı taşmaz
    float clampedH = clamp(aHeight, 0.0, 1.0);
    float bottomWeight = pow(1.0 - clampedH, uBendPower);
    float delayedPhase = (uTime * uWanderSpeed) - clampedH * uWhipLag;
    float whipAmp = uWanderRadius * 0.38 * sin(clampedH * 3.14159265) * (1.0 - clampedH * 0.55);
    vec2 whipWave = vec2(
        sin(delayedPhase * 1.35 + 0.8),
        cos(delayedPhase * 1.15 + 2.1)
    ) * whipAmp;

    vec2 spineXZ = uCurrGroundTip * bottomWeight + whipWave + uCurrCloudSway * (clampedH * clampedH);
    vec3 worldPos = vec3(spineXZ.x + position.x, position.y, spineXZ.y + position.z);

    vec4 viewPos = viewMatrix * modelMatrix * vec4(worldPos, 1.0);
    vec3 viewTangent = normalize((viewMatrix * modelMatrix * vec4(aTangent, 0.0)).xyz);

    // Kameraya her açıdan dönük 3B şerit (billboard ribbon)
    vec3 viewDir = normalize(viewPos.xyz);
    vec3 sideDir = cross(viewDir, viewTangent);
    float sideLen = length(sideDir);
    sideDir = sideLen > 0.0001 ? (sideDir / sideLen) : vec3(1.0, 0.0, 0.0);

    viewPos.xyz += sideDir * (aSide * aWidth * uBoltWidth);
    gl_Position = projectionMatrix * viewPos;

    vSide = aSide;
    vProgress = aProgress;
    vBranchFade = aBranchFade;
}
`;

const lightningFragmentShader = /* glsl */ `
uniform vec3 uBoltColor;
uniform float uBoltIntensity;
uniform float uStrikeFront;

varying float vSide;
varying float vProgress;
varying float vBranchFade;

void main() {
    float dist = abs(vSide);

    // Keskin beyaz-sıcak plazma çekirdeği + yumuşak elektrik halesi
    float core = smoothstep(0.26, 0.0, dist);
    float midGlow = smoothstep(0.68, 0.08, dist) * 0.55;
    float outerHalo = pow(max(0.0, 1.0 - dist), 2.8) * 0.45;

    // İlk saliselerde şimşeğin boydan boya ilerleme (leader stroke) animasyonu
    float leaderMask = 1.0 - smoothstep(uStrikeFront - 0.14, uStrikeFront, vProgress);

    vec3 hotCoreColor = vec3(1.0, 0.99, 1.0);
    vec3 col = mix(uBoltColor, hotCoreColor, clamp(core * 1.15, 0.0, 1.0));

    float alpha = clamp((core * 1.15 + midGlow + outerHalo) * uBoltIntensity * leaderMask * vBranchFade, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
}
`;

function smoothstep(edge0, edge1, x) {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
}

/**
 * Hortum İçi Prosedürel Şimşek Sistemi
 * - Bulut katmanı yoktur; tüm arklar ve çatallar %100 hortum hunisinin iç yarıçapına kilitlidir.
 * - Sıfır GC (Garbage Collection): Tüm TypedArray tamponları başlangıçta bir kez ayrılır.
 */
export function createInFunnelLightning(scene, simParams) {
    const MAX_POLYLINES = 7; // 1 ana gövde + en fazla 6 iç çatal dal
    const MAX_POINTS_PER_LINE = 29; // Orta nokta kırılması (4 iterasyon = 17 nokta, üst sınır 29)
    const MAX_VERTS = MAX_POLYLINES * MAX_POINTS_PER_LINE * 2;
    const MAX_INDICES = MAX_POLYLINES * (MAX_POINTS_PER_LINE - 1) * 6;

    const posArray = new Float32Array(MAX_VERTS * 3);
    const tangentArray = new Float32Array(MAX_VERTS * 3);
    const sideArray = new Float32Array(MAX_VERTS);
    const widthArray = new Float32Array(MAX_VERTS);
    const progressArray = new Float32Array(MAX_VERTS);
    const heightArray = new Float32Array(MAX_VERTS);
    const branchFadeArray = new Float32Array(MAX_VERTS);
    const indexArray = new Uint16Array(MAX_INDICES);

    const geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(posArray, 3);
    const tangentAttr = new THREE.BufferAttribute(tangentArray, 3);
    const sideAttr = new THREE.BufferAttribute(sideArray, 1);
    const widthAttr = new THREE.BufferAttribute(widthArray, 1);
    const progressAttr = new THREE.BufferAttribute(progressArray, 1);
    const heightAttr = new THREE.BufferAttribute(heightArray, 1);
    const branchFadeAttr = new THREE.BufferAttribute(branchFadeArray, 1);
    const indexAttr = new THREE.BufferAttribute(indexArray, 1);

    posAttr.setUsage(THREE.DynamicDrawUsage);
    tangentAttr.setUsage(THREE.DynamicDrawUsage);
    widthAttr.setUsage(THREE.DynamicDrawUsage);
    progressAttr.setUsage(THREE.DynamicDrawUsage);
    heightAttr.setUsage(THREE.DynamicDrawUsage);
    branchFadeAttr.setUsage(THREE.DynamicDrawUsage);
    indexAttr.setUsage(THREE.DynamicDrawUsage);

    geometry.setAttribute("position", posAttr);
    geometry.setAttribute("aTangent", tangentAttr);
    geometry.setAttribute("aSide", sideAttr);
    geometry.setAttribute("aWidth", widthAttr);
    geometry.setAttribute("aProgress", progressAttr);
    geometry.setAttribute("aHeight", heightAttr);
    geometry.setAttribute("aBranchFade", branchFadeAttr);
    geometry.setIndex(indexAttr);
    geometry.setDrawRange(0, 0);

    const config = {
        enabled: true,
        frequency: 1.35, // Saniye başına ortalama şimşek olasılığı / sıklık çarpanı
        innerGlowStrength: 1.65, // Parçacık duvarını içten aydınlatma şiddeti
        innerGlowFalloff: 2.6, // Aydınlanmanın huni içindeki yayılım keskinliği
        boltWidth: 0.11, // 3B şimşek şeridi kalınlığı (0.110)
        branchCount: 3, // İç çatal dal sayısı (0 - 5)
        helicalChance: 0.45, // Sarmal (iç duvar arkı) vs dikey iç şimşek oranı
        color: "#7dd3fc", // Elektrik mavisi-beyaz
    };

    const boltColorObj = new THREE.Color(config.color);

    const material = new THREE.ShaderMaterial({
        vertexShader: lightningVertexShader,
        fragmentShader: lightningFragmentShader,
        uniforms: {
            uTime: { value: 0.0 },
            uBoltWidth: { value: config.boltWidth },
            uBoltColor: { value: boltColorObj },
            uBoltIntensity: { value: 0.0 },
            uStrikeFront: { value: 0.0 },
            uWanderRadius: { value: simParams.uWanderRadius },
            uWanderSpeed: { value: simParams.uWanderSpeed },
            uBendPower: { value: simParams.uBendPower },
            uWhipLag: { value: simParams.uWhipLag },
            uCurrGroundTip: { value: new THREE.Vector2(0, 0) },
            uCurrCloudSway: { value: new THREE.Vector2(0, 0) },
        },
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.visible = false;
    scene.add(mesh);

    // Önceden ayrılmış geçici hesaplama dizileri (GC üretmez)
    const mainNodes = Array.from({ length: MAX_POINTS_PER_LINE }, () => ({
        lx: 0,
        y: 0,
        lz: 0,
        h: 0,
    }));
    const branchNodes = Array.from({ length: MAX_POINTS_PER_LINE }, () => ({
        lx: 0,
        y: 0,
        lz: 0,
        h: 0,
    }));

    // Parçacık shader'ına gönderilecek 3B aydınlanma segment noktaları (omurga-yerel + dünya)
    const localAnchorA = new THREE.Vector3();
    const localAnchorB = new THREE.Vector3();
    const localAnchorC = new THREE.Vector3();
    const anchorHeights = { a: 0.2, b: 0.5, c: 0.8 };

    const worldFlashA = new THREE.Vector3();
    const worldFlashB = new THREE.Vector3();
    const worldFlashC = new THREE.Vector3();

    const state = {
        isStriking: false,
        strikeAge: 0.0,
        strikeDuration: 0.26,
        restrikeCount: 2,
        restrikeSeed: 0.0,
        cooldown: 0.9,
        currentFlashIntensity: 0.0,
    };

    /**
     * Verilen normalize yükseklikte (h: 0..1) hortumun iç boşluk ve kabuk yarıçapını döndürür.
     * Böylece şimşek hiçbir zaman hortumun dışına çıkamaz.
     */
    function getFunnelRadiiAtH(h) {
        const clampedH = Math.max(0.0, Math.min(1.0, h));
        const funnelShape =
            simParams.uMinRadius * 0.35 +
            (simParams.uMaxRadius * 0.14 - simParams.uMinRadius * 0.35) *
                Math.pow(clampedH, 2.25);
        const gs = 1.0 - smoothstep(0.0, 0.14, clampedH);
        const groundSkirt = gs * gs * simParams.uDebrisFlare * 0.18;
        const baseRing = (funnelShape + groundSkirt) * simParams.innerFactor;

        const innerR = Math.max(0.015, baseRing * simParams.uInnerHollow);
        // Şimşek en fazla iç boşluk + duvar kalınlığının %55'ine kadar sokulabilir (dışarı taşmaz)
        const maxSafeR = Math.max(
            0.025,
            baseRing * (simParams.uInnerHollow + simParams.uShellThickness * 0.55)
        );
        return { innerR, maxSafeR };
    }

    function clampInsideFunnel(node) {
        const { maxSafeR } = getFunnelRadiiAtH(node.h);
        const r = Math.hypot(node.lx, node.lz);
        if (r > maxSafeR && r > 0.0001) {
            const scale = maxSafeR / r;
            node.lx *= scale;
            node.lz *= scale;
        }
    }

    /**
     * Bir açık çizgiyi (polyline) GPU şerit tamponuna yazar
     */
    function appendRibbonPolyline(nodes, count, baseWidth, tipWidth, startProg, endProg, branchFade, cursors) {
        if (count < 2) return;

        const baseVert = cursors.vertCount;
        let idxCursor = cursors.indexCount;

        for (let i = 0; i < count; i++) {
            const curr = nodes[i];
            const prev = nodes[Math.max(0, i - 1)];
            const next = nodes[Math.min(count - 1, i + 1)];

            let tx = next.lx - prev.lx;
            let ty = next.y - prev.y;
            let tz = next.lz - prev.lz;
            const tLen = Math.hypot(tx, ty, tz) || 1.0;
            tx /= tLen;
            ty /= tLen;
            tz /= tLen;

            const t = i / (count - 1);
            // Uçlarda doğal incelme
            const endTaper = Math.sin(Math.min(1.0, t * 4.5) * Math.PI * 0.5);
            const width = (baseWidth + (tipWidth - baseWidth) * t) * endTaper;
            const prog = startProg + (endProg - startProg) * t;

            for (let s = 0; s < 2; s++) {
                const vIdx = cursors.vertCount;
                const v3 = vIdx * 3;
                posArray[v3 + 0] = curr.lx;
                posArray[v3 + 1] = curr.y;
                posArray[v3 + 2] = curr.lz;

                tangentArray[v3 + 0] = tx;
                tangentArray[v3 + 1] = ty;
                tangentArray[v3 + 2] = tz;

                sideArray[vIdx] = s === 0 ? -1.0 : 1.0;
                widthArray[vIdx] = width;
                progressArray[vIdx] = prog;
                heightArray[vIdx] = curr.h;
                branchFadeArray[vIdx] = branchFade;

                cursors.vertCount++;
            }

            if (i < count - 1) {
                const v0 = baseVert + i * 2;
                const v1 = v0 + 1;
                const v2 = v0 + 2;
                const v3 = v0 + 3;

                indexArray[idxCursor++] = v0;
                indexArray[idxCursor++] = v1;
                indexArray[idxCursor++] = v2;

                indexArray[idxCursor++] = v2;
                indexArray[idxCursor++] = v1;
                indexArray[idxCursor++] = v3;
            }
        }

        cursors.indexCount = idxCursor;
    }

    /**
     * Hortum içinde yeni bir 3B prosedürel şimşek geometrisi üretir
     */
    function triggerStrike(introProgress = 1.0) {
        // Giriş animasyonunda hortum henüz çok kısaysa çakma
        const maxAllowedH = Math.min(0.88, introProgress * 0.92);
        if (maxAllowedH < 0.25) return;

        const baseMaxY = simParams.uMaxHeight * 0.33;
        const isHelical = Math.random() < config.helicalChance;
        const topDown = Math.random() < 0.65; // Çoğunlukla üst huniden aşağıya, bazen aşağıdan yukarıya

        // Başlangıç ve bitiş yükseklikleri kesinlikle huni sınırları [0.05, maxAllowedH] içinde
        const span = 0.32 + Math.random() * Math.min(0.50, maxAllowedH - 0.12);
        const lowH = 0.05 + Math.random() * Math.max(0.02, maxAllowedH - span - 0.05);
        const highH = Math.min(maxAllowedH, lowH + span);

        const hStart = topDown ? highH : lowH;
        const hEnd = topDown ? lowH : highH;

        const MAIN_COUNT = 21;
        const startTheta = Math.random() * Math.PI * 2.0;
        // Sarmal modda iç duvar boyunca 0.7 - 1.6 tur döner; dikey modda hafif açısal kayma yapar
        const totalTwist = isHelical
            ? (Math.random() < 0.5 ? 1 : -1) * (2.2 + Math.random() * 3.2)
            : (Math.random() - 0.5) * 1.4;

        // 1. Kaba omurga noktalarını oluştur
        for (let i = 0; i < MAIN_COUNT; i++) {
            const t = i / (MAIN_COUNT - 1);
            const h = hStart + (hEnd - hStart) * t;
            const { innerR, maxSafeR } = getFunnelRadiiAtH(h);

            // Sarmal arklar iç duvara yakın, dikey şimşekler göz boşluğu ile iç duvar arasında gezinir
            const radialBias = isHelical
                ? innerR * (0.75 + 0.30 * Math.sin(t * Math.PI))
                : innerR * (0.20 + 0.65 * Math.random());
            const r = Math.min(maxSafeR * 0.85, radialBias);
            const theta = startTheta + totalTwist * t;

            const node = mainNodes[i];
            node.h = h;
            node.y = h * baseMaxY;
            node.lx = Math.cos(theta) * r;
            node.lz = Math.sin(theta) * r;
        }

        // 2. Prosedürel zikzak kırılmaları (Midpoint / Jitter Displacement) + huni içi sınırı
        for (let i = 1; i < MAIN_COUNT - 1; i++) {
            const node = mainNodes[i];
            const { maxSafeR } = getFunnelRadiiAtH(node.h);
            const jitterAmp = maxSafeR * (i % 2 === 0 ? 0.34 : 0.52);

            node.lx += (Math.random() - 0.5) * 2.0 * jitterAmp;
            node.lz += (Math.random() - 0.5) * 2.0 * jitterAmp;
            node.y += (Math.random() - 0.5) * baseMaxY * 0.035;
            node.h = Math.max(0.03, Math.min(maxAllowedH, node.y / Math.max(0.1, baseMaxY)));
            node.y = node.h * baseMaxY;

            clampInsideFunnel(node);
        }

        const cursors = { vertCount: 0, indexCount: 0 };
        appendRibbonPolyline(mainNodes, MAIN_COUNT, 1.0, 0.38, 0.0, 1.0, 1.0, cursors);

        // 3. Ana gövdeden ayrılan iç çatallar (yine %100 huni içinde kalacak şekilde)
        const numBranches = Math.min(5, Math.round(config.branchCount));
        for (let b = 0; b < numBranches; b++) {
            const rootIdx = 2 + Math.floor(Math.random() * (MAIN_COUNT - 6));
            const root = mainNodes[rootIdx];
            const rootProg = rootIdx / (MAIN_COUNT - 1);

            const BRANCH_LEN = 8;
            const branchDirSign = topDown ? -1.0 : 1.0;
            const branchHDelta = branchDirSign * (0.07 + Math.random() * 0.14);
            const branchAngle = Math.atan2(root.lz, root.lx) + (Math.random() - 0.5) * 1.9;

            branchNodes[0].lx = root.lx;
            branchNodes[0].y = root.y;
            branchNodes[0].lz = root.lz;
            branchNodes[0].h = root.h;

            for (let k = 1; k < BRANCH_LEN; k++) {
                const kt = k / (BRANCH_LEN - 1);
                const bh = Math.max(0.03, Math.min(maxAllowedH, root.h + branchHDelta * kt));
                const { innerR, maxSafeR } = getFunnelRadiiAtH(bh);
                const targetR = Math.min(maxSafeR * 0.9, innerR * (0.55 + 0.5 * kt));
                const jitter = maxSafeR * 0.28;

                const bn = branchNodes[k];
                bn.h = bh;
                bn.y = bh * baseMaxY;
                bn.lx =
                    root.lx * (1.0 - kt) +
                    Math.cos(branchAngle + kt * 0.8) * targetR * kt +
                    (Math.random() - 0.5) * jitter;
                bn.lz =
                    root.lz * (1.0 - kt) +
                    Math.sin(branchAngle + kt * 0.8) * targetR * kt +
                    (Math.random() - 0.5) * jitter;

                clampInsideFunnel(bn);
            }

            appendRibbonPolyline(
                branchNodes,
                BRANCH_LEN,
                0.48,
                0.08,
                rootProg,
                Math.min(1.0, rootProg + 0.32),
                0.78,
                cursors
            );
        }

        // 4. Parçacık iç aydınlanması için 3 ana referans noktasını kaydet (Başlangıç, Orta, Uç)
        const midNode = mainNodes[Math.floor(MAIN_COUNT * 0.5)];
        const endNode = mainNodes[MAIN_COUNT - 1];

        localAnchorA.set(mainNodes[1].lx, mainNodes[1].y, mainNodes[1].lz);
        localAnchorB.set(midNode.lx, midNode.y, midNode.lz);
        localAnchorC.set(endNode.lx, endNode.y, endNode.lz);
        anchorHeights.a = mainNodes[1].h;
        anchorHeights.b = midNode.h;
        anchorHeights.c = endNode.h;

        posAttr.needsUpdate = true;
        tangentAttr.needsUpdate = true;
        sideAttr.needsUpdate = true;
        widthAttr.needsUpdate = true;
        progressAttr.needsUpdate = true;
        heightAttr.needsUpdate = true;
        branchFadeAttr.needsUpdate = true;
        indexAttr.needsUpdate = true;

        geometry.setDrawRange(0, cursors.indexCount);

        state.isStriking = true;
        state.strikeAge = 0.0;
        state.strikeDuration = 0.20 + Math.random() * 0.16;
        state.restrikeCount = 1 + Math.floor(Math.random() * 3);
        state.restrikeSeed = Math.random() * 10.0;
        mesh.visible = true;
    }

    /**
     * Yerel huni koordinatını o anki omurga merkezi ile dünya koordinatına çevirir (3 nokta için ~0 maliyet)
     */
    function evalWorldAnchor(localVec, h, elapsedTime, currGroundTip, currCloudSway, outVec) {
        const clampedH = Math.max(0.0, Math.min(1.0, h));
        const bottomWeight = Math.pow(1.0 - clampedH, simParams.uBendPower);
        const delayedPhase = elapsedTime * simParams.uWanderSpeed - clampedH * simParams.uWhipLag;
        const whipAmp =
            simParams.uWanderRadius *
            0.38 *
            Math.sin(clampedH * Math.PI) *
            (1.0 - clampedH * 0.55);

        const spineX =
            currGroundTip.x * bottomWeight +
            Math.sin(delayedPhase * 1.35 + 0.8) * whipAmp +
            currCloudSway.x * (clampedH * clampedH);
        const spineZ =
            currGroundTip.y * bottomWeight +
            Math.cos(delayedPhase * 1.15 + 2.1) * whipAmp +
            currCloudSway.y * (clampedH * clampedH);

        outVec.set(spineX + localVec.x, localVec.y, spineZ + localVec.z);
    }

    function update(elapsedTime, deltaTime, currGroundTip, currCloudSway, introProgress) {
        if (!config.enabled) {
            mesh.visible = false;
            state.isStriking = false;
            state.currentFlashIntensity = 0.0;
            return 0.0;
        }

        // Aktif şimşek yoksa geri sayım yap ve zamanı gelince yeni şimşek çaktır
        if (!state.isStriking) {
            state.cooldown -= deltaTime * config.frequency;
            if (state.cooldown <= 0.0 && introProgress > 0.35) {
                triggerStrike(introProgress);
                // Doğal fırtına ritmi: bazen peş peşe ikili çakar, bazen kısa ara verir
                state.cooldown =
                    Math.random() < 0.28 ? 0.22 + Math.random() * 0.35 : 0.75 + Math.random() * 1.65;
            }
            state.currentFlashIntensity = 0.0;
            return 0.0;
        }

        state.strikeAge += deltaTime;
        const normAge = state.strikeAge / state.strikeDuration;

        if (normAge >= 1.0) {
            state.isStriking = false;
            mesh.visible = false;
            state.currentFlashIntensity = 0.0;
            return 0.0;
        }

        // Omurga uniformlarını senkronize et
        const u = material.uniforms;
        u.uTime.value = elapsedTime;
        u.uBoltWidth.value = config.boltWidth;
        u.uWanderRadius.value = simParams.uWanderRadius;
        u.uWanderSpeed.value = simParams.uWanderSpeed;
        u.uBendPower.value = simParams.uBendPower;
        u.uWhipLag.value = simParams.uWhipLag;
        u.uCurrGroundTip.value.copy(currGroundTip);
        u.uCurrCloudSway.value.copy(currCloudSway);

        // Gerçekçi çok-darbeli (return stroke + re-strike flicker) parlaklık eğrisi
        const envelope = Math.pow(1.0 - normAge, 1.35);
        const flickerWave = Math.sin(
            normAge * Math.PI * (2.0 + state.restrikeCount * 2.5) + state.restrikeSeed
        );
        const flicker = 0.55 + 0.45 * Math.max(0.0, flickerWave);
        const initialSpike = smoothstep(0.22, 0.0, normAge) * 0.55;
        const boltIntensity = Math.min(1.35, (envelope * flicker + initialSpike));

        // İlk %22'lik sürede şimşek ucunun hızla boydan boya ilerlemesi
        u.uStrikeFront.value = Math.min(1.2, normAge / 0.18);
        u.uBoltIntensity.value = boltIntensity;

        // Parçacık iç aydınlanma noktalarını dünya koordinatında güncelle
        evalWorldAnchor(localAnchorA, anchorHeights.a, elapsedTime, currGroundTip, currCloudSway, worldFlashA);
        evalWorldAnchor(localAnchorB, anchorHeights.b, elapsedTime, currGroundTip, currCloudSway, worldFlashB);
        evalWorldAnchor(localAnchorC, anchorHeights.c, elapsedTime, currGroundTip, currCloudSway, worldFlashC);

        state.currentFlashIntensity = boltIntensity * config.innerGlowStrength;
        return state.currentFlashIntensity;
    }

    function setColor(hexString) {
        boltColorObj.set(hexString);
    }

    return {
        mesh,
        config,
        boltColorObj,
        worldFlashA,
        worldFlashB,
        worldFlashC,
        update,
        triggerStrike,
        setColor,
    };
}
