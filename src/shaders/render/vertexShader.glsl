attribute vec2 referenceUV;
attribute float randomHeight;

uniform sampler2D texturePosition;
uniform float uSize;
uniform float uPixelRatio;
uniform float uTime;
uniform float uMaxHeight;
uniform float uTopHeightJitter;
uniform float uColorMode;       // 0: Klasik Beyaz/Monokrom, 1: Gerçekçi Fırtına & Enkaz
uniform float uIntroProgress;   // 0.0 -> 1.0: Alttan yukarıya doğru giriş (oluşum) animasyonu
uniform float uMaxPointSize;    // Yakın çekimde aşırı overdraw'u önleyen üst piksel sınırı

// Hortum İçi Şimşek Aydınlanması (3B Lokalize İçten Parlama)
uniform float uLightningFlash;
uniform float uFlashFalloff;
uniform vec3 uLightningColor;
uniform vec3 uFlashPosA;
uniform vec3 uFlashPosB;
uniform vec3 uFlashPosC;

varying vec3 vColor;
varying float vAlpha;

float distToSegmentSq(vec3 p, vec3 a, vec3 b) {
    vec3 ab = b - a;
    float lenSq = max(0.0001, dot(ab, ab));
    float t = clamp(dot(p - a, ab) / lenSq, 0.0, 1.0);
    vec3 d = p - (a + ab * t);
    return dot(d, d);
}

void main() {
    vec4 newPosition = texture2D(texturePosition, referenceUV);

    // Her parçacığın kendi rastgele tepe tavanına göre normalize yüksekliği
    float baseMaxY = uMaxHeight * 0.33;
    float particleMaxY = baseMaxY * (0.78 + randomHeight * 0.55 * uTopHeightJitter);
    float h = clamp(newPosition.y / max(0.1, particleMaxY), 0.0, 1.0);

    vec4 modelPosition = modelMatrix * vec4(newPosition.xyz, 1.0);
    vec4 viewPosition = viewMatrix * modelPosition;
    gl_Position = projectionMatrix * viewPosition;

    // GİRİŞ ANİMASYONU (INTRO REVEAL): Alttan (h=0) başlayarak yukarıya (h=1) doğru büyüme
    float revealFront = uIntroProgress * 1.28 - 0.04;
    float introScale = (1.0 - smoothstep(revealFront - 0.24, revealFront, h)) * smoothstep(0.0, 0.04, uIntroProgress);

    float heightSizeFactor = mix(0.85, 1.35, h) * (0.75 + 0.5 * randomHeight);
    float rawPointSize = (1.0 / max(0.15, -viewPosition.z)) * uSize * uPixelRatio * heightSizeFactor * introScale;
    gl_PointSize = min(rawPointSize, uMaxPointSize * uPixelRatio);

    // Yaşam süresi ve her parçacığın kendi rastgele tepesinde yumuşak sönümlenmesi
    float lifeFade = smoothstep(0.0, 0.35, newPosition.w);
    float topFade = 1.0 - smoothstep(0.78, 1.0, h) * 0.75;
    float introVisibility = smoothstep(0.0, 0.15, introScale);
    vAlpha = lifeFade * topFade * introVisibility;

    // Kullanıcının özelleştirdiği renk paleti korundu
    vec3 classicWhite = vec3(mix(0.92, 1.0, randomHeight));
    vec3 debrisDust = vec3(0.9412, 0.4196, 0.1765);
    vec3 funnelVapor = vec3(0.88, 0.93, 1.0);
    vec3 stormCloud = vec3(0.2353, 0.5098, 0.8667);

    vec3 stormColor = mix(debrisDust, funnelVapor, smoothstep(0.0, 0.28, h));
    stormColor = mix(stormColor, stormCloud, smoothstep(0.45, 1.0, h));
    stormColor *= (0.8 + 0.35 * randomHeight);

    vec3 finalColor = mix(classicWhite, stormColor, uColorMode);

    // HORTUM İÇİ ŞİMŞEK AYDINLANMASI (Şimşek çakmadığında uniform dallanma sayesinde 0 maliyet)
    if (uLightningFlash > 0.001) {
        float dSq1 = distToSegmentSq(newPosition.xyz, uFlashPosA, uFlashPosB);
        float dSq2 = distToSegmentSq(newPosition.xyz, uFlashPosB, uFlashPosC);
        float minDSq = min(dSq1, dSq2);

        float coreScatter = exp(-minDSq * uFlashFalloff);
        float wallScatter = exp(-minDSq * (uFlashFalloff * 0.18)) * 0.38;
        float illumination = (coreScatter + wallScatter) * uLightningFlash;

        vec3 flashTint = mix(uLightningColor, vec3(1.0, 0.98, 1.0), clamp(coreScatter * 0.8, 0.0, 1.0));
        finalColor += flashTint * illumination;
        vAlpha = min(1.0, vAlpha + illumination * 0.32 * lifeFade * introVisibility);
    }

    vColor = finalColor;
}
