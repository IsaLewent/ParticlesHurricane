uniform float time;
uniform float delta;
uniform float uMinRadius;
uniform float uMaxRadius;
uniform float uMaxHeight;
uniform float innerFactor;
uniform float noiseFreq;
uniform float noiseStrength;
uniform float uRotationSpeed;
uniform float uTimeStrength;
uniform int uCurlOctaves;

// Alt boru (yoğuşma hunisi) zemin gezinme parametreleri
uniform float uWanderRadius;      // Alt ucun zeminde gezinme yarıçapı
uniform float uWanderSpeed;       // Zeminde gezinme hızı
uniform float uBendPower;         // Borunun aşağıdan yukarıya esneme/bükülme keskinliği
uniform float uWhipLag;           // Yükseklikle artan faz gecikmesi (kamçı/yılan kıvrımı etkisi)
uniform float uUpdraftSpeed;      // Yukarı doğru helisel vakum/çekiş hızı
uniform float uDebrisFlare;       // Zemine değen uçta oluşan toz/enkaz eteği genişlemesi

// CPU'da kare başına tek sefer hesaplanan zemin ucu ve üst salınım vektörleri
uniform vec2 uCurrGroundTip;
uniform vec2 uPrevGroundTip;
uniform vec2 uCurrCloudSway;
uniform vec2 uPrevCloudSway;

// Hız, Spawn İvmesi, Tepe Yükseklik Dağılımı ve İç Boşluk Uniformları
uniform float uTopSlowdown;       // Yukarı çıktıkça dönüş hızının yavaşlama oranı (0.0 - 0.95)
uniform float uRandomSpeedVar;    // Parçacıklar arası rastgele hız çeşitliliği (0.0 - 1.0)
uniform float uSpawnBurst;        // Yeniden doğuşta (spawn) ani fırlama/hız ivmesi
uniform float uTopHeightJitter;   // En tepedeki düzlüğü kıran rastgele yükseklik dağılımı
uniform float uInnerHollow;       // Tornadonun iç boşluk (göz) yarıçap çarpanı
uniform float uShellThickness;    // Tornado duvarının et kalınlığı

#include "../includes/curlNoise.glsl"

float rand(vec2 co) {
    return fract(sin(dot(co.xy, vec2(12.9898, 78.233))) * 43758.5453);
}

vec2 rotate2D(vec2 v, float angle) {
    float s = sin(angle);
    float c = cos(angle);
    return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}

/**
 * Tekil an için hortum omurgası C(h, t) (spawn sırasında kullanılır)
 */
vec2 getSpineAtSpawn(float clampedH, float wt) {
    float bottomWeight = pow(1.0 - clampedH, uBendPower);
    float delayedPhase = wt - clampedH * uWhipLag;
    float whipAmp = uWanderRadius * 0.38 * sin(clampedH * PI) * (1.0 - clampedH * 0.55);
    vec2 whipWave = vec2(
        sin(delayedPhase * 1.35 + 0.8),
        cos(delayedPhase * 1.15 + 2.1)
    ) * whipAmp;

    return uCurrGroundTip * bottomWeight + whipWave + uCurrCloudSway * (clampedH * clampedH);
}

void main() {
    vec2 uv = gl_FragCoord.xy / resolution.xy;
    vec4 pos = texture2D(texturePosition, uv);

    // Her parçacık için sabit rastgele tohumlar (ekstra baseParticlesTexture okuması yerine ALU'da üretilir)
    float rndSpeed = rand(uv + vec2(0.13, 0.71));
    float rndTop   = rand(uv + vec2(0.57, 0.29));
    float rndShell = rand(uv + vec2(0.83, 0.41));
    float maxLife  = 1.5 + rand(uv + vec2(0.37, 0.91)) * 2.5;

    // TEPE DÜZLÜĞÜNÜ KIRAN RASTGELE TAVAN YÜKSEKLİĞİ
    float baseMaxY = uMaxHeight * 0.33;
    float crownWave = sin(rndTop * 6.2831 + time * 0.8) * 0.25;
    float particleMaxY = baseMaxY * (0.78 + (rndTop * 0.55 + crownWave * 0.2) * uTopHeightJitter);

    // Parçacık ömrü azaltımı
    pos.a -= (0.010 + delta * 0.22) * mix(0.8, 1.25, rndSpeed);

    float wtCurr = time * uWanderSpeed;

    if (pos.a <= 0.0 || pos.y > particleMaxY) {
        // Yeniden doğarken parçacığa rastgele başlangıç yüksekliği ver
        float spawnRnd = rand(uv + vec2(fract(time * 0.37), 0.19));
        float spawnRatio = spawnRnd * sqrt(spawnRnd); // ~pow(x, 1.5), pow() maliyetinden kaçınır
        pos.y = spawnRatio * particleMaxY * 0.85;
        float spawnH = clamp(pos.y / max(0.1, baseMaxY), 0.0, 1.0);

        // Doğrudan iç boşluğun dışındaki kabukta ve omurga üzerinde doğur
        float spawnH2 = spawnH * spawnH;
        float funnelAtSpawn = mix(uMinRadius * 0.35, uMaxRadius * 0.14, spawnH2 * sqrt(spawnH));
        float shellAtSpawn = uInnerHollow + rndShell * uShellThickness;
        float spawnRadius = max(0.02, funnelAtSpawn * innerFactor * shellAtSpawn);
        float spawnTheta = rand(uv + vec2(time * 0.11, 0.63)) * (PI * 2.0);

        pos.xz = getSpineAtSpawn(spawnH, wtCurr) + vec2(cos(spawnTheta), sin(spawnTheta)) * spawnRadius;
        pos.a = maxLife;
    } else {
        // 1. YÜKSEKLİK ORANI VE ORTAK KATSAYILI DİNAMİK OMURGA HESABI
        float clampedH = clamp(pos.y / max(0.1, baseMaxY), 0.0, 1.0);
        float wtPrev = (time - delta) * uWanderSpeed;

        // Ortak yükseklik ağırlıkları tek sefer hesaplanır (önceki koda göre %65 daha az trigonometri/pow)
        float bottomWeight = pow(1.0 - clampedH, uBendPower);
        float hSq = clampedH * clampedH;
        float whipAmp = uWanderRadius * 0.38 * sin(clampedH * PI) * (1.0 - clampedH * 0.55);
        float lagOffset = clampedH * uWhipLag;

        float phaseCurr = wtCurr - lagOffset;
        float phasePrev = wtPrev - lagOffset;

        vec2 currWhip = vec2(sin(phaseCurr * 1.35 + 0.8), cos(phaseCurr * 1.15 + 2.1)) * whipAmp;
        vec2 prevWhip = vec2(sin(phasePrev * 1.35 + 0.8), cos(phasePrev * 1.15 + 2.1)) * whipAmp;

        vec2 currSpine = uCurrGroundTip * bottomWeight + currWhip + uCurrCloudSway * hSq;
        vec2 prevSpine = uPrevGroundTip * bottomWeight + prevWhip + uPrevCloudSway * hSq;

        // Omurga yer değiştirdikçe parçacığı omurga ile birlikte taşı (Advection)
        pos.xz += (currSpine - prevSpine);
        vec2 localXZ = pos.xz - currSpine;

        // 2. SPAWN İVMESİ + RASTGELE HIZ + YÜKSEKLİĞE GÖRE YAVAŞLAYAN DÖNÜŞ HIZI
        float lifeProgress = clamp(pos.a / maxLife, 0.0, 1.0);
        float sp = smoothstep(0.65, 1.0, lifeProgress);
        float spawnPulse = (sp * sp) * uSpawnBurst;

        // pow(x, 6.0) yerine 3 hızlı çarpım
        float gustBase = max(0.0, sin(time * 2.5 + rndSpeed * 25.0));
        float gust2 = gustBase * gustBase;
        float microGust = (gust2 * gust2 * gust2) * (uSpawnBurst * 0.45);
        float burstMultiplier = 1.0 + spawnPulse + microGust;

        float randomSpeedFactor = mix(1.0, 0.45 + rndSpeed * 1.25, uRandomSpeedVar);
        float heightSpeedFactor = mix(1.0, 1.0 - clamp(uTopSlowdown, 0.0, 0.95), pow(clampedH, 0.75));

        float currentRadius = length(localXZ);
        float baseAngularVel = (uRotationSpeed / (currentRadius + 0.045)) * PI;
        float angle = baseAngularVel * heightSpeedFactor * randomSpeedFactor * burstMultiplier * delta;
        localXZ = rotate2D(localXZ, angle);

        // 3. İÇ BOŞLUK (HOLLOW CORE) VE HUNİ DUVARI KORUMA
        float funnelShape = mix(uMinRadius * 0.35, uMaxRadius * 0.14, hSq * sqrt(clampedH));
        float gs = 1.0 - smoothstep(0.0, 0.14, clampedH);
        float groundSkirt = (gs * gs) * uDebrisFlare * 0.18;

        float particleShell = uInnerHollow + rndShell * uShellThickness;
        float baseRingRadius = (funnelShape + groundSkirt) * innerFactor;
        float minInnerRadius = max(0.01, baseRingRadius * uInnerHollow);
        float targetRadius = max(0.015, baseRingRadius * particleShell);

        float localLen = length(localXZ);
        vec2 dir = localLen > 0.0001 ? (localXZ / localLen) : vec2(1.0, 0.0);
        float pullStrength = mix(0.20, 0.08, clampedH);
        localXZ = mix(localXZ, dir * targetRadius, pullStrength);

        if (length(localXZ) < minInnerRadius) {
            localXZ = mix(localXZ, dir * minInnerRadius, 0.45);
        }

        pos.xz = currSpine + localXZ;

        // 4. YUKARI VAKUM (Helisel Updraft)
        float updraft = uUpdraftSpeed * heightSpeedFactor * randomSpeedFactor * (1.0 + spawnPulse * 0.5) * delta * 0.25;
        pos.y += updraft;

        // 5. TÜRBÜLANS VE TEPE DALGALANMASI (Curl Noise - 0 ise tamamen atlanır)
        if (noiseStrength > 0.0005) {
            vec3 noise = curl(
                vec3(localXZ.x, pos.y, localXZ.y) * noiseFreq,
                time * uTimeStrength,
                uCurlOctaves
            ) * (noiseStrength * 0.05);

            float turbulenceMask = mix(0.18, 1.5, clampedH * sqrt(clampedH));
            noise.y *= mix(1.0, 1.0 + uTopHeightJitter * 1.8, smoothstep(0.65, 1.0, clampedH));
            pos.xyz += noise * turbulenceMask;
        }
    }

    gl_FragColor = pos;
}
