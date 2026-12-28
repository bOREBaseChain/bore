// The struck coin on the front page: engraved rings and the "b" stem, lit by the pointer. One WebGL quad.
window.startHero = function (cv, manual) {
  const gl = cv.getContext('webgl', { antialias: false, preserveDrawingBuffer: !!manual });
  if (!gl) return () => {};
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fs = `precision highp float;
uniform vec2 R;uniform float T;uniform vec2 M;uniform vec3 C;uniform float D;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fb(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*n(p);p=p*2.03+7.1;a*=.5;}return s;}
float ln(float ph,float d){return 1.-smoothstep(d*.25,d*1.5,abs(sin(ph)));}
// two families of engraved waves crossing in a band
float weave(float a,float t,float N,float k,float px,float r,float w){
  float g=0.;
  for(int i=0;i<3;i++){float o=float(i)*2.0944;
    float ph=t*k+1.9*sin(N*a+o)+.8*sin(N*2.*a-o);
    float d=px*(k/w+N*3.2/max(r,.05));
    g=max(g,ln(ph,d));}
  return g;}
float band(float r,float a,float b,float px){return smoothstep(a-px,a+px,r)*(1.-smoothstep(b-px,b+px,r));}
void main(){
  float s=min(R.y,R.x*1.15);
  vec2 p=(gl_FragCoord.xy-R*C.xy)/s*2./C.z;
  float px=2./s/C.z;
  p*=mat2(1.,.03*M.x,.03*M.y,1.);
  float r=length(p),A=atan(p.y,p.x),a=A+T*.02,a2=A-T*.035;
  float crack=fb(p*2.6+3.)+.5*fb(p*9.);
  float ridge=abs(fb(p*3.1+vec2(1.7,9.2))-.5);
  float split=smoothstep(.0,.02,ridge)*.65+.35;
  float la=atan(M.y+.35,M.x+.6)+.35*sin(T*.21);
  float li=.16+1.05*pow(max(0.,cos(A-la)),3.)+.6*pow(max(0.,cos(A-la-2.75)),5.);
  float g=0.,glow=0.;
  float b0=band(r,.80,.95,px);
  g+=b0*weave(a,(r-.80)/.15,36.,15.,px,r,.15)*.62;
  g+=band(r,.952,.957,px)*.95+band(r,.797,.800,px)*.5;
  float disc=band(r,.49,.797,px);
  g+=disc*weave(a2,(r-.49)/.31,24.,30.,px,r,.31)*.10;
  float b1=band(r,.335,.485,px),q=(r-.335)/.15;
  float bev=sqrt(max(0.,1.-pow(q*2.-1.,2.)));
  g+=b1*(weave(a2,q,48.,17.,px,r,.15)*(.5+.55*bev)+.10*bev);
  g+=band(r,.481,.486,px)*1.3;
  float rim=band(r,.303,.337,px);
  g+=rim*(1.05+.35*sin((r-.303)*184.))*(.75+.5*crack);
  float core=band(r,.170,.303,px);
  g+=core*(.13+.20*crack)*(.7+.3*weave(a,(r-.17)/.133,30.,12.,px,r,.133));
  g+=band(r,.168,.172,px)*.6;
  // stem of the b
  vec2 q2=p-vec2(-.400,.415);
  float stem=smoothstep(.086+px,.086-px,abs(q2.x))*smoothstep(.420+px,.420-px,abs(q2.y))*step(.484,r);
  float sw=max(ln(q2.y*150.+2.6*sin(q2.x*70.),px*330.),ln(q2.y*150.-2.6*sin(q2.x*70.),px*330.));
  g=mix(g,.10+.62*sw,stem);
  g+=(1.-smoothstep(px,px*2.5,abs(abs(q2.x)-.086)))*step(abs(q2.y),.420)*step(.484,r)*.8;
  float lit=li*(.55+.6*crack)*split;
  vec3 deep=vec3(0.,.0,1.),hi=vec3(.62,.75,1.);
  float v=g*lit*D;
  vec3 c=mix(deep*.95+vec3(.05,.10,.0),hi,smoothstep(.35,1.25,v))*v*1.55;
  glow=D*(exp(-abs(r-.32)*7.)*step(.168,r)*.26*li+exp(-abs(r-.95)*14.)*.05*li);
  c+=vec3(.02,.06,1.)*glow;
  c*=.94+.12*h(gl_FragCoord.xy+fract(T));
  c+=vec3(.0196,.0235,.0588);
  gl_FragColor=vec4(c,1.);}`;
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(o)); return o; };
  const pr = gl.createProgram();
  gl.attachShader(pr, sh(gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0,1);}'));
  gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(pr); gl.useProgram(pr);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.bindAttribLocation(pr, 0, 'p'); gl.vertexAttribPointer(gl.getAttribLocation(pr, 'p'), 2, gl.FLOAT, false, 0, 0);
  const U = k => gl.getUniformLocation(pr, k), uR = U('R'), uT = U('T'), uM = U('M'), uC = U('C'), uD = U('D');
  gl.uniform3f(uC, .5, .555, 1); gl.uniform1f(uD, 1);
  if (manual) return (t, mx, my, x, y, z, dim) => { // used to render stills and films
    if (cv.width !== cv.clientWidth || cv.height !== cv.clientHeight) { cv.width = cv.clientWidth; cv.height = cv.clientHeight; gl.viewport(0, 0, cv.width, cv.height); }
    gl.uniform2f(uR, cv.width, cv.height); gl.uniform1f(uT, t); gl.uniform2f(uM, mx, my); gl.uniform3f(uC, x, y, z); gl.uniform1f(uD, dim); gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  let m = [0, 0], to = [-.3, .5], raf, dead = false;
  const mv = e => { to = [e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2]; if (still) frame(0); };
  addEventListener('pointermove', mv);
  function frame(t) {
    if (dead) return;
    const d = Math.min(devicePixelRatio || 1, 1.75), w = cv.clientWidth * d | 0, h = cv.clientHeight * d | 0;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; gl.viewport(0, 0, w, h); }
    m = m.map((v, i) => v + (to[i] - v) * (still ? 1 : .05));
    gl.uniform2f(uR, w, h); gl.uniform1f(uT, still ? 0 : t / 1000); gl.uniform2f(uM, m[0], m[1]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!still) raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);
  if (still) addEventListener('resize', () => frame(0));
  return () => { dead = true; cancelAnimationFrame(raf); removeEventListener('pointermove', mv); };
};
