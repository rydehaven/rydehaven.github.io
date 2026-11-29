// fx.js — the cinematic look.
//   Sun flare (Medium and High): when you ride towards the sun, a warm glow, a long horizontal streak and a few soft
//   rings appear around it, like a film camera. It's drawn on top of the 3D view with plain page elements, so it costs
//   almost nothing and can't upset the 3D drawing.
//   Glow and grade (High): bright things (the sun, sunlit sky) glow softly, then a gentle warm colour grade, a touch
//   more contrast and darker corners. If the graphics card can't do it, it switches itself off and the plain view stays.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

const GradeShader = {
  uniforms: { tDiffuse: { value: null }, uVig: { value: 0.32 }, uWarm: { value: 0.55 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float uVig; uniform float uWarm; varying vec2 vUv;
    void main(){
      vec4 c = texture2D(tDiffuse, vUv); vec3 col = c.rgb;
      col = mix(col, col * vec3(1.07, 1.0, 0.9), uWarm);                    // warm, golden light
      float l = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(l), col, 1.06);                                         // a little richer colour
      col = (col - 0.5) * 1.05 + 0.5;                                        // a little more contrast
      vec2 d = (vUv - 0.5) * vec2(1.25, 1.0);
      col *= mix(1.0, 1.0 - uVig, smoothstep(0.35, 0.85, length(d)));      // darker corners
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), c.a);
    }`,
};

export function makeFx({ renderer, scene, camera, view, sunDir, msaa = false }) {
  // ---- sun flare: page elements over the 3D view ----
  const box = document.createElement('div');
  box.className = 'sunfx';
  box.innerHTML = '<i class="sf-glow"></i><i class="sf-streak"></i><i class="sf-core"></i><i class="sf-ring r1"></i><i class="sf-ring r2"></i><i class="sf-ring r3"></i><i class="sf-ring r4"></i>';
  view.appendChild(box);
  if (!document.getElementById('sunfxCss')) {
    const st = document.createElement('style'); st.id = 'sunfxCss';
    st.textContent = `
.sunfx{position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:1;opacity:0;transition:opacity .25s linear}
.sunfx i{position:absolute;left:0;top:0;border-radius:50%;will-change:transform;mix-blend-mode:screen}
.sf-glow{width:640px;height:640px;margin:-320px 0 0 -320px;background:radial-gradient(circle,rgba(255,236,196,.55) 0%,rgba(255,206,140,.22) 22%,rgba(255,180,110,.08) 45%,transparent 70%)}
.sf-core{width:120px;height:120px;margin:-60px 0 0 -60px;background:radial-gradient(circle,rgba(255,255,248,.95) 0%,rgba(255,244,214,.6) 25%,transparent 70%)}
.sf-streak{width:1400px;height:10px;margin:-5px 0 0 -700px;border-radius:0!important;background:radial-gradient(ellipse at center,rgba(255,240,210,.55) 0%,rgba(255,210,150,.18) 35%,transparent 70%)}
.sf-ring{border:2px solid rgba(255,214,160,.14);background:radial-gradient(circle,rgba(255,220,170,.06),transparent 70%)}
.sf-ring.r1{width:90px;height:90px;margin:-45px 0 0 -45px}.sf-ring.r2{width:46px;height:46px;margin:-23px 0 0 -23px;background:rgba(160,220,255,.10);border-color:rgba(160,220,255,.12)}
.sf-ring.r3{width:160px;height:160px;margin:-80px 0 0 -80px}.sf-ring.r4{width:30px;height:30px;margin:-15px 0 0 -15px;background:rgba(255,190,140,.16);border:0}`;
    document.head.appendChild(st);
  }
  const els = [...box.children], RING = { r1: 0.6, r2: 1.0, r3: 1.4, r4: 1.8 };   // rings sit along the line from the sun through the middle of the screen
  const p = new THREE.Vector3(), fwd = new THREE.Vector3();
  let flareOn = true, shown = -1;
  function updateFlare() {
    if (!flareOn) { if (shown !== 0) { box.style.opacity = '0'; shown = 0; } return; }
    camera.getWorldDirection(fwd);
    const facing = fwd.dot(sunDir);                                       // 1 = looking straight at the sun
    p.copy(camera.position).addScaledVector(sunDir, 1000).project(camera);
    const w = view.clientWidth, h = view.clientHeight, edge = Math.max(Math.abs(p.x), Math.abs(p.y));
    let k = facing > 0 && p.z < 1 ? 1 - THREE.MathUtils.smoothstep(edge, 0.75, 1.35) : 0;
    k *= THREE.MathUtils.smoothstep(facing, 0.35, 0.8);
    const op = +(k * 0.95).toFixed(2);
    if (op !== shown) { box.style.opacity = String(op); shown = op; }
    if (op <= 0) return;
    const sx = (p.x * 0.5 + 0.5) * w, sy = (-p.y * 0.5 + 0.5) * h, cx = w / 2, cy = h / 2;
    for (const el of els) {
      const f = el.classList.contains('sf-ring') ? RING[el.classList[1]] : 0;
      const x = sx + (cx - sx) * f, y = sy + (cy - sy) * f;
      el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
    }
  }

  // ---- glow and grade (High only) ----
  let composer = null, bloom = null, post = false, broken = false;
  function buildComposer() {
    if (composer || broken) return;
    try {
      const size = renderer.getSize(new THREE.Vector2()), pr = renderer.getPixelRatio();
      const rt = new THREE.WebGLRenderTarget(size.x * pr, size.y * pr, { type: THREE.HalfFloatType, samples: msaa && renderer.capabilities.isWebGL2 ? 4 : 0 });
      composer = new EffectComposer(renderer, rt);
      composer.setPixelRatio(pr); composer.setSize(size.x, size.y);
      composer.addPass(new RenderPass(scene, camera));
      bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.32, 0.6, 1.0);
      composer.addPass(bloom);
      composer.addPass(new OutputPass());                                  // tone mapping + colours for the screen
      composer.addPass(new ShaderPass(GradeShader));
    } catch (e) { console.warn('cinematic effects off', e); broken = true; composer = null; }
  }

  return {
    setPost(on) { post = !!on && !broken; if (post) buildComposer(); if (!composer) post = false; },
    setFlare(on) { flareOn = !!on; if (!flareOn) updateFlare(); },
    get post() { return post; },
    resize(w, h) { if (composer) { composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); } },
    render() {
      try { updateFlare(); } catch (e) { flareOn = false; box.style.opacity = '0'; }
      if (post && composer) {
        try { composer.render(); return; }
        catch (e) { console.warn('cinematic effects off', e); broken = true; post = false; }
      }
      renderer.render(scene, camera);
    },
  };
}
