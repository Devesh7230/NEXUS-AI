// Silhouettes and colors from the supplied Water animals demo.
function E(g, x, y, rx, ry, rot) { g.beginPath(); g.ellipse(x, y, rx, ry, rot || 0, 0, 6.2832); g.fill(); }
function P(g, p) { g.beginPath(); g.moveTo(p[0], p[1]); for (var i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.closePath(); g.fill(); }
function PM(g, p) { P(g, p); var m = p.slice(); for (var i = 0; i < m.length; i += 2) m[i] = 200 - m[i]; P(g, m); }

const shapes = {
  moths: {color: [240, 160, 106], draw: function (g) {
    E(g, 100, 108, 6, 34); E(g, 100, 68, 9, 9);
    E(g, 62, 82, 44, 24, -0.5); E(g, 138, 82, 44, 24, 0.5);
    E(g, 72, 128, 30, 17, 0.6); E(g, 128, 128, 30, 17, -0.6);
    g.lineWidth = 2.5; g.lineCap = 'round'; g.strokeStyle = '#000';
    g.beginPath(); g.moveTo(96, 60); g.quadraticCurveTo(84, 40, 78, 26); g.moveTo(104, 60); g.quadraticCurveTo(116, 40, 122, 26); g.stroke(); } },
  rabbits: {color: [246, 200, 160], draw: function (g) {
    E(g, 96, 142, 50, 32); E(g, 70, 144, 30, 30); E(g, 148, 110, 22, 20);
    E(g, 142, 64, 7, 28, 0.15); E(g, 158, 66, 7, 26, 0.3); E(g, 44, 138, 10, 10);
    E(g, 130, 170, 18, 7); E(g, 78, 174, 22, 7); } },
  turtles: {color: [124, 203, 155], draw: function (g) {
    E(g, 100, 104, 42, 52); E(g, 100, 40, 13, 15); P(g, [92, 50, 108, 50, 106, 62, 94, 62]);
    E(g, 48, 72, 32, 11, -0.6); E(g, 152, 72, 32, 11, 0.6);
    E(g, 66, 152, 18, 9, 0.7); E(g, 134, 152, 18, 9, -0.7); P(g, [93, 150, 107, 150, 100, 176]); } },
  squid: {color: [240, 111, 160], draw: function (g) {
    E(g, 100, 74, 22, 48); PM(g, [100, 18, 58, 54, 98, 66]); E(g, 100, 120, 22, 14);
    g.lineWidth = 4.5; g.lineCap = 'round'; g.strokeStyle = '#000';
    for (var k = 0; k < 6; k++) { var x0 = 82 + k * 7.2; g.beginPath(); g.moveTo(x0, 128); g.quadraticCurveTo(x0 + (k % 2 ? 12 : -12), 158, x0 + (k - 2.5) * 5, 186); g.stroke(); } } },
  owls: {color: [242, 230, 200], draw: function (g) {
    E(g, 100, 122, 46, 56); E(g, 100, 68, 40, 34); PM(g, [64, 54, 64, 24, 86, 40]);
    E(g, 54, 128, 12, 40, 0.1); E(g, 146, 128, 12, 40, -0.1); E(g, 84, 180, 12, 6); E(g, 116, 180, 12, 6);
    g.globalCompositeOperation = 'destination-out'; E(g, 83, 68, 12, 12); E(g, 117, 68, 12, 12);
    g.globalCompositeOperation = 'source-over'; E(g, 83, 68, 4, 4); E(g, 117, 68, 4, 4); P(g, [95, 76, 105, 76, 100, 92]); } },
  flyingfish: {color: [127, 224, 216], draw: function (g) {
    E(g, 102, 106, 62, 20); P(g, [42, 106, 8, 76, 16, 106, 8, 136]);
    P(g, [120, 94, 88, 40, 44, 54, 84, 98]); P(g, [112, 118, 90, 152, 62, 144, 92, 112]); } },
  eagles: {color: [244, 246, 250], draw: function (g) {
    E(g, 100, 112, 12, 30); E(g, 100, 74, 11, 11); P(g, [100, 74, 112, 78, 100, 88]);
    PM(g, [92, 92, 62, 66, 30, 62, 4, 78, 26, 80, 2, 96, 28, 98, 8, 118, 36, 112, 28, 130, 62, 114, 92, 120]);
    P(g, [90, 136, 80, 176, 100, 168, 120, 176, 110, 136]); } }
};

const badge = document.getElementById('waterAnimal');
const context = badge.getContext('2d');
const coordinateSize = 256;
const referenceWidth = 128;
const opacitySteps = 5;
const samples = new Map();
const particles = [];

function sampleShape(animal) {
  if (samples.has(animal)) return samples.get(animal);
  const stencil = document.createElement('canvas');
  stencil.width = stencil.height = 200;
  const pen = stencil.getContext('2d', {willReadFrequently: true});
  shapes[animal].draw(pen);
  const pixels = pen.getImageData(0, 0, 200, 200).data;
  const points = [];
  for (let index = 0; index < 200 * 200; index++) {
    if (pixels[index * 4 + 3] > 128) points.push(index);
  }
  samples.set(animal, points);
  return points;
}

let selected;
let colors;
let radiusScale = 1;
let particleCount = 0;
let previousTime;
let animation;

function retarget(particle, points) {
  const point = points[Math.floor(Math.random() * points.length)];
  particle.targetX = 28 + point % 200 + Math.random() - 0.5;
  particle.targetY = 28 + Math.floor(point / 200) + Math.random() - 0.5;
}

function resizeBadge(width) {
  if (!width) return;
  const backingSize = Math.round(width * window.devicePixelRatio);
  if (badge.width !== backingSize) badge.width = badge.height = backingSize;
  const scale = Math.max(1, width / referenceWidth);
  particleCount = Math.round(620 * scale * scale);
  radiusScale = 1 / scale;
}

function drawWaterAnimal(time) {
  const animal = badge.dataset.animal;
  if (Object.hasOwn(shapes, animal) && animal !== selected) {
    const points = sampleShape(animal);
    for (const particle of particles) retarget(particle, points);
    const [red, green, blue] = shapes[animal].color;
    colors = Array.from({length: opacitySteps}, (_, index) =>
      `rgba(${red},${green},${blue},${0.18 + (index + 0.5) * 0.35 / opacitySteps})`);
    selected = animal;
  }
  if (selected) {
    const points = sampleShape(selected);
    if (particles.length > particleCount) particles.length = particleCount;
    while (particles.length < particleCount) {
      const particle = {
        vx: 0, vy: 0,
        phase: Math.random() * Math.PI * 2,
        radius: 1.1 + Math.random() * 1.9,
      };
      retarget(particle, points);
      particle.x = particle.targetX;
      particle.y = particle.targetY;
      particles.push(particle);
    }
    const dt = previousTime === undefined ? 1 : Math.min(2, (time - previousTime) / 16.667);
    const damping = Math.pow(0.8, dt);
    const pixelScale = badge.width / coordinateSize;
    context.setTransform(pixelScale, 0, 0, pixelScale, 0, 0);
    context.clearRect(0, 0, coordinateSize, coordinateSize);
    context.globalCompositeOperation = 'lighter';
    for (const particle of particles) {
      const ripple = Math.sin(time / 480 + particle.phase) * 2.5;
      particle.vx = (particle.vx + (particle.targetX + ripple - particle.x) * 0.034 * dt) * damping;
      particle.vy = (particle.vy + (particle.targetY - ripple - particle.y) * 0.034 * dt) * damping;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
    }
    for (let shade = 0; shade < opacitySteps; shade++) {
      context.fillStyle = colors[shade];
      context.beginPath();
      for (let index = shade; index < particles.length; index += opacitySteps) {
        const {x, y, radius} = particles[index];
        const dot = radius * radiusScale;
        context.moveTo(x + dot, y);
        context.arc(x, y, dot, 0, Math.PI * 2);
      }
      context.fill();
    }
  }
  previousTime = time;
  animation = requestAnimationFrame(drawWaterAnimal);
}

function splash(event) {
  const bounds = badge.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const x = (event.clientX - bounds.left) * coordinateSize / bounds.width;
  const y = (event.clientY - bounds.top) * coordinateSize / bounds.height;
  for (const particle of particles) {
    const dx = particle.x - x;
    const dy = particle.y - y;
    const distance = Math.hypot(dx, dy);
    if (distance >= 48) continue;
    const force = (48 - distance) * 0.26 / Math.max(1, distance);
    particle.vx += dx * force;
    particle.vy += dy * force;
  }
}

if (context) {
  new ResizeObserver(([entry]) => resizeBadge(entry.contentRect.width)).observe(badge);
  badge.addEventListener('pointermove', splash);
  badge.addEventListener('pointerdown', splash);
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting && animation === undefined) {
      previousTime = undefined;
      animation = requestAnimationFrame(drawWaterAnimal);
    } else if (!entry.isIntersecting && animation !== undefined) {
      cancelAnimationFrame(animation);
      animation = undefined;
    }
  }).observe(badge);
}
