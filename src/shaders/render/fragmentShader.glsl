varying vec3 vColor;
varying float vAlpha;

void main() {
    // Karekök (length) ve pipeline kıran discard yerine karesel mesafe ile yumuşak çekirdek
    vec2 d = gl_PointCoord - vec2(0.5);
    float distSq = dot(d, d);

    // dist = 0.5 -> distSq = 0.25, dist = 0.18 -> distSq = 0.0324
    float alpha = smoothstep(0.25, 0.0324, distSq) * vAlpha;

    gl_FragColor = vec4(vColor, alpha);
}
