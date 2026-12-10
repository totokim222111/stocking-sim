/** Pure cloth solver. Bone matrices are column-major arrays of sixteen numbers. */
export const HIPS = 'J_Bip_C_Hips';
const EPS = 1e-12;
const HINGE_DEFAULTS = {
  max_deg: 150, step_deg: 2, clearance: 0.008, max_rate_deg: 240, trap_radius: 0.07, max_step_deg: 32,
};
const HINGE_EDGE_SAMPLES = [0.25, 0.5, 0.75];
const DEG = Math.PI/180;
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const cross = (a, b) => [a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]];
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v)*t);

function unit(vector, fallback) {
  const length = Math.sqrt(dot(vector, vector));
  return length > EPS ? vector.map(v => v/length) : fallback;
}

function linearDet(m) {
  return m[0]*(m[5]*m[10] - m[6]*m[9]) - m[4]*(m[1]*m[10] - m[2]*m[9]) +
    m[8]*(m[1]*m[6] - m[2]*m[5]);
}

function transform(m, p) {
  const [x, y, z] = p;
  return [m[0]*x + m[4]*y + m[8]*z + m[12],
    m[1]*x + m[5]*y + m[9]*z + m[13], m[2]*x + m[6]*y + m[10]*z + m[14]];
}

function inverseAffine(m, det) {
  if (!det) throw new Error('Singular cloth bind matrix');
  const [a, d, g, , b, e, h, , c, f, i] = m;
  const inverse = [
    (e*i - f*h)/det, (f*g - d*i)/det, (d*h - e*g)/det, 0,
    (c*h - b*i)/det, (a*i - c*g)/det, (b*g - a*h)/det, 0,
    (b*f - c*e)/det, (c*d - a*f)/det, (a*e - b*d)/det, 0, 0, 0, 0, 1,
  ];
  inverse.splice(12, 3, ...transform(inverse, [-m[12], -m[13], -m[14]]));
  return inverse;
}

function perpendicular(axis) {
  return unit(cross(axis, Math.abs(axis[0]) <= Math.abs(axis[1]) ? [1, 0, 0] : [0, 1, 0]), [1, 0, 0]);
}

function project(vector, axis) {
  const along = dot(vector, axis);
  return vector.map((value, j) => value - along*axis[j]);
}

function rotationBasis(matrix) {
  const x = unit(matrix.slice(0, 3), [1, 0, 0]);
  const z = unit(cross(x, matrix.slice(4, 7)), perpendicular(x));
  return [...x, ...cross(z, x), ...z];
}

function rotate(basis, [x, y, z]) {
  return [0, 1, 2].map(j => basis[j]*x + basis[j + 3]*y + basis[j + 6]*z);
}

function unrotate(basis, vector) {
  return [0, 3, 6].map(j => dot(basis.slice(j, j + 3), vector));
}

function smoothstep(lo, hi, value) {
  const t = Math.min(1, Math.max(0, (value - lo)/(hi - lo)));
  return t*t*(3 - 2*t);
}

export function capsuleData(capsule, margin, item, maxThickness = 0) {
  const [ax, ay, az, bx, by, bz, ra, rb] = capsule;
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const axis = unit([dx, dy, dz], [0, 1, 0]), basis = capsule.slice(8);
  let radius = Math.max(ra, rb) + margin + maxThickness;
  let ellipse = null;
  if (item.axes) {
    const { u: localU, su, sv } = item.axes;
    const u = unit(project(rotate(basis, localU), axis), perpendicular(axis));
    ellipse = { u, v: cross(axis, u), su, sv, du: 1/su - 1, dv: 1/sv - 1 };
    radius *= Math.max(1, su, sv);
  }
  const length2 = dx*dx + dy*dy + dz*dz;
  return {
    axis, basis, ellipse,
    ax, ay, az, dx, dy, dz, inverse: length2 > EPS*EPS ? 1/length2 : 0, ra: ra + margin, dr: rb - ra,
    lx: Math.min(ax, bx) - radius, hx: Math.max(ax, bx) + radius,
    ly: Math.min(ay, by) - radius, hy: Math.max(ay, by) + radius,
    lz: Math.min(az, bz) - radius, hz: Math.max(az, bz) + radius,
  };
}

function metricLength2(x, y, z, ellipse) {
  if (ellipse) {
    const { u, v, du, dv } = ellipse;
    const a = (x*u[0] + y*u[1] + z*u[2])*du, b = (x*v[0] + y*v[1] + z*v[2])*dv;
    x += a*u[0] + b*v[0];
    y += a*u[1] + b*v[1];
    z += a*u[2] + b*v[2];
  }
  return x*x + y*y + z*z;
}

function contact(px, py, pz, cap, localNormal, overlapTolerance = null, thickness = 0, measure = null,
    outwardNormal = null, thicknessOut = 0) {
  if (px < cap.lx || px > cap.hx || py < cap.ly || py > cap.hy || pz < cap.lz || pz > cap.hz) return null;
  const { ax, ay, az, dx, dy, dz, inverse, ra, dr, axis, ellipse, basis } = cap;
  let vx = px - ax, vy = py - ay, vz = pz - az;
  const t = inverse ? Math.min(1, Math.max(0, (vx*dx + vy*dy + vz*dz)*inverse)) : 0.5;
  vx -= t*dx;
  vy -= t*dy;
  vz -= t*dz;
  const length2 = metricLength2(vx, vy, vz, ellipse);
  if (outwardNormal && vx*outwardNormal[0] + vy*outwardNormal[1] + vz*outwardNormal[2] < 0) {
    thickness = thicknessOut;
  }
  const radius = ra + t*dr + thickness;
  if (overlapTolerance !== null) return radius > overlapTolerance &&
    length2 < (radius - overlapTolerance)*(radius - overlapTolerance);
  if (radius <= 0 || length2 >= radius*radius) return null;
  const length = Math.sqrt(length2);
  if (measure === 'bind') return radius - length;
  if (measure === 'radial') {
    const residual = radius > EPS && length2 < (radius - EPS)*(radius - EPS);
    if (length > EPS) return [(radius - length)*Math.sqrt(vx*vx + vy*vy + vz*vz)/length, residual];
    const direction = perpendicular(axis);
    const metric = Math.sqrt(metricLength2(...direction, ellipse));
    const delta = [vx, vy, vz].map((v, j) => radius*(direction[j]/metric) - v);
    return [Math.sqrt(dot(delta, delta)), residual];
  }
  let surface = length > EPS ? [vx/length, vy/length, vz/length] : null;
  let redirected = false, radial, blend = 0;
  if (localNormal) {
    const d = unit(project(rotate(basis, localNormal), axis), perpendicular(axis));
    if (surface) {
      radial = unit([vx, vy, vz], d);
      const alignment = dot(radial, d);
      redirected = alignment < -0.2;
      if (redirected) radial = unit(radial.map((value, j) => value + (0.2 - alignment)*d[j]), d);
    } else {
      radial = d;
    }
    blend = smoothstep(0.3, 0.8, (radius - length)/radius);
    if (blend) radial = unit(lerp(radial, d, blend), d);
  }
  if (redirected || blend || !surface) {
    const direction = radial ?? perpendicular(axis);
    const metric = Math.sqrt(metricLength2(...direction, ellipse));
    surface = direction.map(v => v/metric);
  }
  return [radius*surface[0] - vx, radius*surface[1] - vy, radius*surface[2] - vz, t, surface, redirected];
}

function bindOverlap([x, y, z], cap, thickness) {
  return contact(x, y, z, cap, null, null, thickness, 'bind') ?? 0;
}

function hingeRotation(offset, axis) {
  return [project(offset, axis), cross(axis, offset)];
}

function hingePoint(point, [radial, tangent], c, s) {
  return point.map((v, j) => v + (c*radial[j] + s*tangent[j]));
}

function hingeAngle(grid, samples, retained, body) {
  function peakDepth(angle, limit, points) {
    // Zero requests only an overlap test. A positive limit is the incumbent worst depth.
    const cosDelta = Math.cos(angle) - 1, sine = Math.sin(angle);
    let peak = 0;
    for (const [point, rotation, thickness, allowance] of points) {
      const [x, y, z] = hingePoint(point, rotation, cosDelta, sine);
      for (let k = 0; k < body.length; k++) {
        const cap = body[k], effective = thickness - allowance[k];
        if (limit === 0) {
          if (contact(x, y, z, cap, null, EPS, effective)) return 1;
        } else {
          const hit = contact(x, y, z, cap, null, null, effective);
          if (hit) {
            peak = Math.max(peak, Math.sqrt(dot(hit, hit)));
            if (peak >= limit) return peak;
          }
        }
      }
    }
    return peak;
  }

  function cleanAngle(points, maxAngle = Infinity) {
    let lo = 0;
    for (let angle of grid) {
      if (angle > maxAngle + EPS) break;
      if (peakDepth(angle, 0, points) === 0) {
        if (angle) {
          for (let i = 0; i < 4; i++) {
            const mid = (lo + angle)*0.5;
            if (peakDepth(mid, 0, points) === 0) angle = mid;
            else lo = mid;
          }
        }
        return angle;
      }
      lo = angle;
    }
    return null;
  }

  // Keep full-column clearance up to 100 deg (preserves idle/walk/jog/sit/sprint bit-identically).
  // Above 100 deg (deep crouch / squat), avoid flipping the skirt into the chest just to clear near-waist r1.
  let angle = cleanAngle(samples, 100*DEG);
  if (angle !== null) return [angle, 'full'];
  const remaining = retained.map(i => samples[i]);
  if (remaining.length < samples.length) {
    // Evaluate the entry angle of every disconnected clean interval of `remaining` and choose
    // the one minimizing full-sample penetration (prevents wrong-side under-thigh traps in deep crouch!).
    let bestAngle = null, bestDepth = Infinity, prevClean = false, prevAngle = 0;
    for (const cand of grid) {
      if (peakDepth(cand, 0, remaining) === 0) {
        if (!prevClean) {
          let entry = cand;
          if (entry > 0) {
            let lo = prevAngle;
            for (let i = 0; i < 4; i++) {
              const mid = (lo + entry)*0.5;
              if (peakDepth(mid, 0, remaining) === 0) entry = mid;
              else lo = mid;
            }
          }
          const depth = peakDepth(entry, bestDepth, samples);
          if (depth < bestDepth - EPS) {
            bestDepth = depth;
            bestAngle = entry;
          }
        }
        prevClean = true;
      } else {
        prevClean = false;
      }
      prevAngle = cand;
    }
    if (bestAngle !== null) return [bestAngle, 'relaxed'];
  }

  let bestAngle = 0, bestDepth = Infinity;
  for (const angle of grid) {
    const depth = peakDepth(angle, bestDepth, remaining);
    // Keep the first angle when penetration differs only at floating-point precision.
    if (depth < bestDepth - EPS) {
      bestAngle = angle;
      bestDepth = depth;
    }
  }
  return [bestAngle, 'fallback'];
}

function includePoint(bounds, [x, y, z]) {
  if (x < bounds[0]) bounds[0] = x;
  if (x > bounds[1]) bounds[1] = x;
  if (y < bounds[2]) bounds[2] = y;
  if (y > bounds[3]) bounds[3] = y;
  if (z < bounds[4]) bounds[4] = z;
  if (z > bounds[5]) bounds[5] = z;
}

export class ClothSolver {
  constructor(spec, bindMatrices = null) {
    this.spec = spec;
    this.columns = spec.columns;
    this.rows = spec.rows;
    this.closed = spec.closed;
    this.stride = this.rows + 1;
    this.params = spec.params;
    this.h = 1/this.params.substep_hz;
    this.gravity = this.params.gravity;
    this.gravityTiltScale = this.params.gravity_tilt_scale ?? 3;
    this.gravityLiftScale = this.params.gravity_lift_scale ?? 1;
    const { pinch_depth: pinchDepth = 0.006, pinch_release_substeps: pinchReleaseSubsteps = 6 } = this.params;
    this.pinchDepth = pinchDepth;
    this.pinchReleaseSubsteps = pinchReleaseSubsteps;
    if (!Number.isFinite(this.pinchDepth) || this.pinchDepth <= 0 ||
        !Number.isInteger(this.pinchReleaseSubsteps) || this.pinchReleaseSubsteps < 1) {
      throw new Error('Invalid cloth pinch parameters');
    }
    const thicknessScale = this.params.thickness_scale ?? 0.5;
    const skin = this.params.cloth_skin ?? 0.002;
    if (![thicknessScale, skin, this.gravityLiftScale].every(value => Number.isFinite(value) && value >= 0)) {
      throw new Error('Invalid cloth thickness or lift gravity parameters');
    }
    this.bodyColliders = spec.colliders.flatMap((item, i) => item.side === 'body' ? [i] : []);
    this.collisionOrder = spec.colliders.map((_, i) => i).sort((a, b) =>
      Number(spec.colliders[a].side === 'body') - Number(spec.colliders[b].side === 'body'));
    this.rest = spec.rest.flat();
    const scaledGrid = key => {
      const grid = spec[key];
      if (grid === undefined) return Array(this.rest.length).fill(0);
      if (!Array.isArray(grid) || grid.length !== this.columns ||
          grid.some(column => !Array.isArray(column) || column.length !== this.stride ||
            Array.from(column).some(value => !Number.isFinite(value) || value < 0))) {
        throw new Error(`Invalid cloth ${key} grid`);
      }
      return grid.flat().map(v => skin + thicknessScale*(v - skin));
    };
    this.thickness = scaledGrid('thickness');
    this.useThicknessOut = this.params.use_thickness_out === true && spec.thickness_out !== undefined;
    this.thicknessOut = this.useThicknessOut ? scaledGrid('thickness_out') : Array(this.rest.length).fill(0);
    this.maxThickness = this.thickness.reduce((max, value) => Math.max(max, value), 0);
    this.maxFreeThickness = this.thicknessOut.reduce((max, value) => Math.max(max, value), this.maxThickness);
    this.drive = spec.drive.flat();
    this.hinge = this.params.hinge == null ? null : { ...HINGE_DEFAULTS, ...this.params.hinge };
    if (this.hinge) {
      const { max_deg: maximum, step_deg: step, clearance, max_rate_deg: closeRate,
        open_rate_deg: openRate, trap_radius: radius, max_step_deg: maxStep } = this.hinge;
      if (!Number.isFinite(step) || step <= 0 ||
          ![maximum, clearance, closeRate, radius, maxStep].every(v => Number.isFinite(v) && v >= 0) ||
          (openRate != null && (!Number.isFinite(openRate) || openRate < 0))) {
        throw new Error('Invalid cloth hinge parameters');
      }
      this.hingeGrid = Array.from({ length: Math.ceil(maximum/step) + 1 }, (_, i) => Math.min(maximum, i*step)*DEG);
      this.hingeCloseRate = closeRate*DEG;
      this.hingeOpenRate = openRate == null ? Infinity : openRate*DEG;
      this.hingeMaxStep = maxStep*DEG;
      this.hingeNeighbors = Array.from({ length: this.columns }, (_, c) => [-1, 1].map(d =>
        this.closed ? ((c + d) % this.columns + this.columns) % this.columns :
          Math.min(this.columns - 1, Math.max(0, c + d))));
      this.hingeAdjacent = this.hingeNeighbors.map((neighbors, c) => [...new Set(neighbors)].filter(n => n !== c));
      this.hingeRetained = [];
      this.hingeNear = [];
      this.hingeSamples = [];
      for (let c = 0; c < this.columns; c++) {
        const start = c*this.stride, h = this.rest[start];
        const moving = Array.from({ length: this.rows }, (_, r) => start + r + 1);
        const samples = moving.map(i => [i, i, 0]);
        for (const i of moving) {
          for (const t of HINGE_EDGE_SAMPLES) samples.push([i - 1, i, t]);
        }
        for (const n of this.hingeAdjacent[c]) {
          for (const i of moving) samples.push([i, n*this.stride + i - start, 0.5]);
        }
        this.hingeSamples.push(samples);
        const inside = samples.map(([a, b, t]) => {
          const offset = subtract(lerp(this.rest[a], this.rest[b], t), h);
          return dot(offset, offset) <= radius*radius;
        });
        this.hingeRetained.push(inside.flatMap((near, i) => near ? [] : [i]));
        this.hingeNear.push(inside.slice(0, this.rows).flatMap((near, i) => near ? [start + i + 1] : []));
      }
    }
    this.names = [...new Set([HIPS, ...this.drive.flatMap(weights => weights.map(([name]) => name)),
      ...spec.colliders.map(item => item.bone)])];
    this.fixed = this.rest.map((_, i) => i % this.stride === 0);
    this.vertical = [];
    this.horizontal = [];
    this.shear = [];
    this.bend = [];
    for (let c = 0; c < this.columns; c++) {
      for (let r = 0; r < this.stride; r++) {
        const i = c*this.stride + r;
        if (r) this.vertical.push(this.edge(i - 1, i));
        if (c + 1 < this.columns || this.closed) {
          const j = ((c + 1) % this.columns)*this.stride + r;
          this.horizontal.push(this.edge(i, j));
          if (r) this.shear.push(this.edge(i - 1, j), this.edge(i, j - 1));
        }
        if (r > 0 && r < this.rows) {
          const lengthSum = this.edge(i - 1, i)[2] + this.edge(i, i + 1)[2];
          this.bend.push([...this.edge(i - 1, i + 1), lengthSum]);
        }
      }
    }
    this.edges = [...this.horizontal, ...this.vertical];
    this.collisionEdges = this.edges.filter(([a, b]) => !this.fixed[a] || !this.fixed[b]);
    this.edgeThickness = this.collisionEdges.map(([a, b]) => (this.thickness[a] + this.thickness[b])*0.5);
    this.edgeThicknessOut = this.collisionEdges.map(([a, b]) => (this.thicknessOut[a] + this.thicknessOut[b])*0.5);
    this.movable = this.fixed.flatMap((fixed, i) => fixed ? [] : [i]);
    this.restFrames = this.rest.map((_, i) => this.frame(this.rest, i));
    this.hingeAngles = null;
    this.hingeNoSolution = [];
    this.trapped = new Set();
    this.bind = null;
    if (bindMatrices) {
      this.setBind(bindMatrices);
      this.calibrateBind();
    }
  }

  edge(a, b) {
    const delta = subtract(this.rest[b], this.rest[a]);
    return [a, b, Math.sqrt(dot(delta, delta))];
  }

  setBind(bind) {
    this.bind = Object.fromEntries(Object.entries(bind).map(([name, matrix]) => [name, Array.from(matrix)]));
    this.bindDet = Object.fromEntries(this.names.map(name => [name, linearDet(this.bind[name])]));
    const inverse = Object.fromEntries(this.names.map(name => [name, inverseAffine(this.bind[name], this.bindDet[name])]));
    this.bindDrive = this.drive.map((weights, i) => weights.map(([name, weight]) =>
      [name, weight, transform(inverse[name], this.rest[i])]));
    this.hipBind = rotationBasis(this.bind[HIPS]);
    this.colliderNormals = this.spec.colliders.map(({ bone, side }) => {
      if (side !== 'body') return [null, null];
      const basis = rotationBasis(this.bind[bone]);
      const normals = this.restFrames.map(frame => [0, 3, 6].map(j => dot(frame[2], basis.slice(j, j + 3))));
      const midpoints = this.collisionEdges.map(([a, b]) => normals[a].map((value, j) => value + normals[b][j]));
      return [normals, midpoints];
    });
  }

  frame(points, i, fallback = [[0, -1, 0], [0, 0, -1], [1, 0, 0]]) {
    const c = Math.floor(i/this.stride), r = i % this.stride;
    const left = this.closed ? (c - 1 + this.columns) % this.columns : Math.max(0, c - 1);
    const right = this.closed ? (c + 1) % this.columns : Math.min(this.columns - 1, c + 1);
    const downVector = subtract(points[c*this.stride + Math.min(r + 1, this.rows)],
      points[c*this.stride + Math.max(r - 1, 0)]);
    const tangent = subtract(points[right*this.stride + r], points[left*this.stride + r]);
    if (dot(downVector, downVector) <= EPS*EPS) return fallback;
    const normalVector = cross(downVector, tangent);
    if (dot(normalVector, normalVector) <= EPS*EPS) return fallback;
    const down = unit(downVector, fallback[0]), normal = unit(normalVector, fallback[2]);
    return [down, cross(normal, down), normal];
  }

  calibrateBind() {
    const { goals, capsules, scale } = this.poseInputs(this.bind);
    const colliders = this.bodyColliders.map(k =>
      capsuleData(capsules[k], this.params.margin, this.spec.colliders[k], this.maxThickness*scale));
    this.bindPointOverlap = capsules.map(() => Array(goals.length).fill(0));
    this.bindEdgeOverlap = capsules.map(() => Array(this.collisionEdges.length).fill(0));
    this.bodyColliders.forEach((k, i) => {
      const cap = colliders[i];
      this.bindPointOverlap[k] = goals.map((point, j) => bindOverlap(point, cap, this.thickness[j]*scale));
      this.bindEdgeOverlap[k] = this.collisionEdges.map(([a, b], j) =>
        bindOverlap(lerp(goals[a], goals[b], 0.5), cap, this.edgeThickness[j]*scale));
    });
    if (this.hinge) {
      this.hingeBindOverlap = this.hingeSamples.map(samples => samples.map(([a, b, t]) =>
        colliders.map(cap => bindOverlap(lerp(goals[a], goals[b], t), cap, this.sampleThickness(a, b, t)*scale))));
      this.hingeBindAngles = this.hingeSearch(goals, capsules, scale).angles;
    }
  }

  sampleThickness(a, b, t) {
    return this.thickness[a]*(1 - t) + this.thickness[b]*t;
  }

  hingeSearch(goals, capsules, scale = 1) {
    const body = this.bodyColliders.map(k =>
      capsuleData(capsules[k], this.hinge.clearance, this.spec.colliders[k], this.maxThickness*scale));
    const waist = Array.from({ length: this.columns }, (_, c) => goals[c*this.stride]);
    const center = [0, 1, 2].map(j => waist.reduce((sum, p) => sum + p[j], 0)/this.columns);
    const rotations = [], status = [], axes = [];
    for (const [c, h] of waist.entries()) {
      const start = c*this.stride;
      const [left, right] = this.hingeNeighbors[c];
      let axis = unit(subtract(waist[right], waist[left]), [0, 0, 0]);
      const down = subtract(goals[start + 1], h);
      if (dot(cross(axis, down), subtract(h, center)) < 0) axis = axis.map(v => -v);
      const points = goals.slice(start + 1, start + this.stride);
      rotations.push(points.map(p => hingeRotation(subtract(p, h), axis)));
      axes.push(axis);
    }
    const angles = waist.map((h, c) => {
      const axis = axes[c];
      if (!body.length || dot(axis, axis) === 0) {
        status.push('inactive');
        return 0;
      }
      const samples = this.hingeSamples[c].map(([a, b, t], i) => {
        const p = lerp(goals[a], goals[b], t);
        const cb = Math.floor(b/this.stride), rb = b % this.stride;
        let rotation;
        if (cb === c) {
          rotation = hingeRotation(subtract(p, h), axis);
        } else {
          // Each endpoint rotates about its own hinge.
          const ra = rotations[c][a % this.stride - 1], other = rotations[cb][rb - 1];
          rotation = [lerp(ra[0], other[0], t), lerp(ra[1], other[1], t)];
        }
        return [p, rotation, this.sampleThickness(a, b, t)*scale, this.hingeBindOverlap[c][i]];
      });
      const [angle, result] = hingeAngle(this.hingeGrid, samples, this.hingeRetained[c], body);
      status.push(result);
      return angle;
    });
    return { angles, rotations, status };
  }

  hingeGoals(goals, capsules, scale, dt) {
    const { angles, rotations, status } = this.hingeSearch(goals, capsules, scale);
    this.hingeNoSolution = status.flatMap((result, c) => result === 'relaxed' || result === 'fallback' ? [c] : []);
    this.trapped = new Set(this.hingeNoSolution.flatMap(c => this.hingeNear[c]));
    const need = angles.map((angle, c) => Math.max(0, angle - this.hingeBindAngles[c]));
    this.hingeNeedAngles = need;
    let cover = need;
    for (let i = 0; i < this.columns; i++) {
      const raised = this.hingeNeighbors.map(([left, right], c) =>
        Math.max(cover[c], cover[left] - this.hingeMaxStep, cover[right] - this.hingeMaxStep));
      if (raised.every((angle, c) => angle === cover[c])) break;
      cover = raised;
    }
    let smooth = this.hingeNeighbors.map(([left, right], c) =>
      Math.max(0.25*cover[left] + 0.5*cover[c] + 0.25*cover[right], need[c]));
    if (dt !== null) {
      smooth = smooth.map((angle, c) => {
        const prev = this.hingeAngles[c];
        return Math.min(prev + this.hingeOpenRate*dt, Math.max(angle, prev - this.hingeCloseRate*dt));
      });
    }
    for (const [c, angle] of smooth.entries()) {
      if (angle) {
        const cosDelta = Math.cos(angle) - 1, sine = Math.sin(angle);
        for (const [r, rotation] of rotations[c].entries()) {
          const i = c*this.stride + r + 1;
          goals[i] = hingePoint(goals[i], rotation, cosDelta, sine);
        }
      }
    }
    // Natural curved knee-drape: when a column hinges high (>75 deg in deep crouch/squat),
    // gently curl the lower hem (r >= 3) downward over the knee cap while staying strictly outside body capsules!
    if (this.rows >= 4 && this.bodyColliders.length) {
      const drapeCaps = this.bodyColliders.map(k =>
        capsuleData(capsules[k], this.hinge.clearance, this.spec.colliders[k], this.maxThickness*scale));
      const waist = Array.from({ length: this.columns }, (_, c) => goals[c*this.stride]);
      for (let c = 0; c < this.columns; c++) {
        const angle = smooth[c];
        if (angle <= 75*DEG) continue;
        const droop = smoothstep(75*DEG, 145*DEG, angle);
        const start = c*this.stride;
        const [left, right] = this.hingeNeighbors[c];
        const axis = unit(subtract(waist[right], waist[left]), [0, 0, 0]);
        if (dot(axis, axis) === 0) continue;
        const pivot = goals[start + 2];
        const rotProbe = hingeRotation(subtract(goals[start + this.rows], pivot), axis);
        const pPos = hingePoint(goals[start + this.rows], rotProbe, Math.cos(0.05) - 1, Math.sin(0.05));
        const pNeg = hingePoint(goals[start + this.rows], rotProbe, Math.cos(-0.05) - 1, Math.sin(-0.05));
        const sign = pPos[1] < pNeg[1] ? 1 : -1;
        for (const [rr, maxCurlDeg] of [[3, 20], [4, 42]]) {
          const idx = start + rr;
          const prevPt = goals[idx - 1];
          const rotR = hingeRotation(subtract(goals[idx], pivot), axis);
          for (const frac of [1, 0.75, 0.5, 0.25]) {
            const angD = sign*maxCurlDeg*DEG*droop*frac;
            const cand = hingePoint(goals[idx], rotR, Math.cos(angD) - 1, Math.sin(angD));
            const mid = lerp(prevPt, cand, 0.5);
            let hitAny = false;
            for (let bi = 0; bi < drapeCaps.length; bi++) {
              const k = this.bodyColliders[bi];
              const eff = this.thickness[idx]*scale - this.bindPointOverlap[k][idx];
              const effMid = (this.thickness[idx - 1] + this.thickness[idx])*0.5*scale -
                Math.max(this.bindPointOverlap[k][idx - 1], this.bindPointOverlap[k][idx]);
              if (contact(cand[0], cand[1], cand[2], drapeCaps[bi], null, EPS, eff) ||
                  contact(mid[0], mid[1], mid[2], drapeCaps[bi], null, EPS, effMid)) {
                hitAny = true;
                break;
              }
            }
            if (!hitAny) {
              goals[idx] = cand;
              break;
            }
          }
        }
      }
    }
    return smooth;
  }

  poseInputs(matrices) {
    const scale = name => Math.cbrt(Math.abs(linearDet(matrices[name])/this.bindDet[name]));
    const goals = this.bindDrive.map(weights => {
      const goal = [0, 0, 0];
      for (const [name, weight, point] of weights) {
        const p = transform(matrices[name], point);
        for (let j = 0; j < 3; j++) goal[j] += weight*p[j];
      }
      return goal;
    });
    const hip = rotationBasis(matrices[HIPS]);
    const gravityDelta = subtract(this.gravity, rotate(hip, unrotate(this.hipBind, this.gravity)));
    const capsules = this.spec.colliders.map(({ bone, a, b, ra, rb, axes, side }) => {
      const s = scale(bone);
      const matrix = matrices[bone];
      const basis = axes || side === 'body' ? rotationBasis(matrix) : [];
      return [...transform(matrix, a), ...transform(matrix, b), ra*s, rb*s, ...basis];
    });
    return { goals, capsules, scale: scale(HIPS), gravityDelta };
  }

  inputs(matrices, dt = null) {
    const pose = this.poseInputs(matrices);
    const hingeAngles = this.hinge ? this.hingeGoals(pose.goals, pose.capsules, pose.scale, dt) : null;
    return { ...pose, hingeAngles };
  }

  reset(boneMatrices) {
    if (!this.bind) this.setBind(boneMatrices);
    this.calibrateBind();
    const { goals, capsules, scale, gravityDelta, hingeAngles } = this.inputs(boneMatrices);
    this.goal = goals;
    this.capsules = capsules;
    this.scale = scale;
    this.gravityDelta = gravityDelta;
    this.hingeAngles = hingeAngles;
    this.x = goals.map(p => [...p]);
    this.xp = goals.map(p => [...p]);
    this.acc = 0;
    this.lastSubsteps = 0;
    this.pinched = new Set();
    this.pinchClearSteps = Array(this.x.length).fill(0);
  }

  step(boneMatrices, dt) {
    if (!Number.isFinite(dt)) throw new Error('dt must be finite');
    this.lastSubsteps = 0;
    if (dt === 0) return this.x;
    if (dt < 0 || dt > 0.1) {
      this.reset(boneMatrices);
      return this.x;
    }
    this.acc += dt;
    const due = Math.floor((this.acc + EPS)/this.h);
    const n = Math.min(due, this.params.max_substeps);
    this.lastSubsteps = n;
    const { goals, capsules, scale, gravityDelta, hingeAngles } = this.inputs(boneMatrices, dt);
    this.acc = Math.max(0, this.acc - due*this.h);
    let previousCaps = this.capsules;
    for (let step = 0; step < n; step++) {
      const t = (step + 1)/n;
      const stageGoals = t < 1 ? this.goal.map((p, i) => lerp(p, goals[i], t)) : goals;
      const stageCaps = t < 1 ? this.capsules.map((cap, i) => lerp(cap, capsules[i], t)) : capsules;
      const stageScale = t < 1 ? this.scale + (scale - this.scale)*t : scale;
      const stageGravity = t < 1 ? lerp(this.gravityDelta, gravityDelta, t) : gravityDelta;
      const stageAngles = hingeAngles && t < 1 ?
        this.hingeAngles.map((a, i) => a + (hingeAngles[i] - a)*t) : hingeAngles;
      this.substep(stageGoals, stageCaps, previousCaps, stageScale, stageGravity, stageAngles);
      previousCaps = stageCaps;
    }
    this.goal = goals;
    this.capsules = capsules;
    this.scale = scale;
    this.gravityDelta = gravityDelta;
    this.hingeAngles = hingeAngles;
    return this.x;
  }

  move(i, dx, dy, dz) {
    const p = this.x[i];
    p[0] += dx;
    p[1] += dy;
    p[2] += dz;
  }

  constrain(a, b, target, stiffness, min = 0, max = Infinity) {
    const fixA = this.fixed[a], fixB = this.fixed[b];
    if (fixA && fixB) return;
    const p = this.x[a], q = this.x[b];
    let dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
    const length = Math.sqrt(dx*dx + dy*dy + dz*dz);
    if (length <= EPS) [dx, dy, dz] = unit(subtract(this.rest[b], this.rest[a]), [1, 0, 0]);
    let corrected;
    if (length < min) corrected = min;
    else if (length > max) corrected = max;
    else corrected = Math.max(min, length + stiffness*(target - length));
    const factor = (length - corrected)*(fixA || fixB ? 1 : 0.5)/(length > EPS ? length : 1);
    const mx = dx*factor, my = dy*factor, mz = dz*factor;
    if (!fixA) this.move(a, mx, my, mz);
    if (!fixB) this.move(b, -mx, -my, -mz);
  }

  verticalBasis() {
    // Factor the anchored column's J J^T once, using its directions at entry.
    const basis = [];
    for (const [a, b] of this.vertical) {
      const direction = unit(subtract(this.x[b], this.x[a]), this.restFrames[a][0]);
      if (this.fixed[a]) {
        basis.push([direction, 0, 0, 1]);
      } else {
        const [previous, , , pivot] = basis.at(-1);
        const coupling = -dot(direction, previous), factor = coupling/pivot;
        basis.push([direction, coupling, factor, 2 - factor*coupling]);
      }
    }
    return basis;
  }

  projectVertical(scale, basis) {
    const { x, fixed, vertical } = this;
    // Apply the length residual through both ends of every movable edge.
    const right = [];
    for (const [k, [a, b, rest]] of vertical.entries()) {
      const delta = subtract(x[b], x[a]);
      const error = Math.sqrt(dot(delta, delta)) - rest*scale;
      right.push(fixed[a] ? error : error - basis[k][2]*right[k-1]);
    }
    for (let k = vertical.length - 1; k >= 0; k--) {
      const [a, b] = vertical[k], [direction, , , pivot] = basis[k];
      const remaining = k + 1 < basis.length ? basis[k+1][1]*right[k+1] : 0;
      const impulse = (right[k] - remaining)/pivot;
      right[k] = impulse;
      const dx = direction[0]*impulse, dy = direction[1]*impulse, dz = direction[2]*impulse;
      if (!fixed[a]) this.move(a, dx, dy, dz);
      this.move(b, -dx, -dy, -dz);
    }

    // Finish at the exact sphere intersection along the frozen direction.
    for (const [k, [a, b, rest]] of vertical.entries()) {
      const [direction] = basis[k], delta = subtract(x[b], x[a]);
      const parallel = dot(delta, direction), target = rest*scale;
      const tangent = delta.map((v, j) => v - parallel*direction[j]);
      const reach = target*target - dot(tangent, tangent);
      if (reach >= 0 && parallel >= 0) {
        const correction = Math.sqrt(reach) - parallel;
        this.move(b, direction[0]*correction, direction[1]*correction, direction[2]*correction);
      } else {
        // A large fold can put the frozen ray beyond the sphere.
        const radial = unit(delta, this.restFrames[a][0]);
        for (let j = 0; j < 3; j++) x[b][j] = x[a][j] + radial[j]*target;
      }
    }
  }

  substep(goals, capsules, previousCaps, scale, gravityDelta, angles) {
    const { x, xp, fixed, params, spec, stride } = this;
    const verticalBasis = this.verticalBasis();
    // Freeze the cloth frames for this substep, before contact moves the grid.
    const outerNormals = this.useThicknessOut ?
      x.map((_, i) => this.frame(x, i, this.restFrames[i])[2]) : null;
    const outerEdges = outerNormals && this.collisionEdges.map(([a, b]) => lerp(outerNormals[a], outerNormals[b], 0.5));
    const keep = 1 - params.damping;
    const gravity = gravityDelta.map(v => v*this.gravityTiltScale*this.h*this.h);
    const lift = angles ? angles.map(angle => this.gravityLiftScale*(1 - Math.cos(angle))) :
      Array(this.columns).fill(0);
    const fall = lift.map(f => this.gravity.map(v => v*f*this.h*this.h));
    for (let i = 0; i < x.length; i++) {
      const p = x[i], q = xp[i], liftGravity = fall[Math.floor(i/stride)];
      for (let j = 0; j < 3; j++) {
        const next = fixed[i] ? goals[i][j] : p[j] + (p[j] - q[j])*keep + gravity[j] + liftGravity[j];
        q[j] = p[j];
        p[j] = next;
      }
    }
    for (let i = 0; i < x.length; i++) {
      if (fixed[i]) continue;
      const p = x[i], goal = goals[i], strength = spec.drive_stiffness[i % stride - 1];
      for (let j = 0; j < 3; j++) p[j] += (goal[j] - p[j])*strength;
    }
    const normals = goals.map((_, i) => this.frame(goals, i, this.restFrames[i])[2]);
    const limits = spec.max_distance.map(v => v*scale);
    const stops = spec.backstop.map(v => v*scale);
    const frictionMoves = Array(x.length).fill(null);
    const thickness = this.thickness.map(v => v*scale);
    const edgeThickness = this.edgeThickness.map(v => v*scale);
    const thicknessOut = this.thicknessOut.map(v => v*scale);
    const edgeThicknessOut = this.edgeThicknessOut.map(v => v*scale);
    const colliders = capsules.map((cap, i) => {
      const item = spec.colliders[i];
      const maxThickness = item.side === 'body' ? this.maxThickness : this.maxFreeThickness;
      return capsuleData(cap, params.margin, item, maxThickness*scale);
    });
    const { horizontal, bend } = params;
    const horizontalLengths = this.horizontal.map(([a, b, rest]) => {
      const delta = subtract(goals[b], goals[a]);
      return Math.max(rest*scale, Math.sqrt(dot(delta, delta)));
    });
    for (let iteration = 0; iteration < params.iterations; iteration++) {
      for (const [i, [a, b]] of this.horizontal.entries()) {
        this.constrain(a, b, horizontalLengths[i], horizontal.stiffness);
      }
      for (const [a, b, rest] of this.shear) this.constrain(a, b, rest*scale, params.shear_stiffness);
      for (const [a, b, rest, lengthSum] of this.bend) {
        this.constrain(a, b, rest*scale, bend.stiffness, lengthSum*scale*bend.min_ratio);
      }
      for (let i = 0; i < x.length; i++) {
        if (fixed[i]) continue;
        const p = x[i], g = goals[i];
        const dx = p[0] - g[0], dy = p[1] - g[1], dz = p[2] - g[2];
        const length2 = dx*dx + dy*dy + dz*dz, limit = limits[i % stride - 1];
        if (length2 > limit*limit) {
          const factor = limit/Math.sqrt(length2);
          p[0] = g[0] + dx*factor;
          p[1] = g[1] + dy*factor;
          p[2] = g[2] + dz*factor;
        }
      }
      for (let i = 0; i < x.length; i++) {
        if (fixed[i]) continue;
        const p = x[i], g = goals[i], n = normals[i];
        const excess = -((p[0] - g[0])*n[0] + (p[1] - g[1])*n[1] + (p[2] - g[2])*n[2]) - stops[i % stride - 1];
        if (excess > 0) this.move(i, n[0]*excess, n[1]*excess, n[2]*excess);
      }
      // A midpoint is inside the bounds of the particles. Expand after every
      // correction so this broad phase cannot mask a later collider contact.
      const bounds = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
      for (const p of x) includePoint(bounds, p);
      for (const k of this.collisionOrder) {
        const cap = colliders[k], previous = previousCaps[k], current = capsules[k];
        if (cap.lx > bounds[1] || cap.hx < bounds[0] || cap.ly > bounds[3] || cap.hy < bounds[2] ||
            cap.lz > bounds[5] || cap.hz < bounds[4]) continue;
        const [restNormals, midNormals] = this.colliderNormals[k];
        const pointOverlap = this.bindPointOverlap[k], edgeOverlap = this.bindEdgeOverlap[k];
        const body = spec.colliders[k].side === 'body';
        const pointSides = body ? null : outerNormals, edgeSides = body ? null : outerEdges;
        for (const i of this.movable) {
          if (body && (this.trapped.has(i) || this.pinched.has(i))) continue;
          const p = x[i], hit = contact(p[0], p[1], p[2], cap, restNormals?.[i], null,
            thickness[i] - pointOverlap[i], null, pointSides?.[i], thicknessOut[i]);
          if (hit) this.collide(i, -1, hit, previous, current, frictionMoves, bounds);
        }
        for (let i = 0; i < this.collisionEdges.length; i++) {
          const [a, b] = this.collisionEdges[i];
          const moveA = body && (this.trapped.has(a) || this.pinched.has(a)) ? -1 : a;
          const moveB = body && (this.trapped.has(b) || this.pinched.has(b)) ? -1 : b;
          if ((moveA < 0 || this.fixed[a]) && (moveB < 0 || this.fixed[b])) continue;
          const p = x[a], q = x[b];
          const hit = contact((p[0] + q[0])*0.5, (p[1] + q[1])*0.5, (p[2] + q[2])*0.5,
            cap, midNormals?.[i], null, edgeThickness[i] - edgeOverlap[i], null, edgeSides?.[i], edgeThicknessOut[i]);
          if (hit) this.collide(moveA, moveB, hit, previous, current, frictionMoves, bounds);
        }
      }
      for (const [i, [a, b]] of this.horizontal.entries()) {
        const length = horizontalLengths[i];
        this.constrain(a, b, length, 0, length*horizontal.min_ratio, length*horizontal.max_ratio);
      }
      this.projectVertical(scale, verticalBasis);
    }
    for (const i of this.movable) {
      const movement = frictionMoves[i];
      const p = x[i], q = xp[i];
      if (movement) {
        for (let j = 0; j < 3; j++) q[j] += (p[j] - movement[j] - q[j])*params.friction;
        for (let j = 0; j < 3; j++) q[j] = p[j] - 0.5*(p[j] - q[j]);
      }
      const wasPinched = this.pinched.has(i);
      // Only body overlap can enter or extend a pinch. Free overlap still
      // participates in the final residual-velocity check.
      let deepest = 0, residual = false;
      for (const k of this.bodyColliders) {
        const hit = contact(p[0], p[1], p[2], colliders[k], null, null,
          thickness[i] - this.bindPointOverlap[k][i], 'radial');
        if (!hit) continue;
        deepest = Math.max(deepest, hit[0]);
        residual ||= hit[1];
        if (deepest > this.pinchDepth && residual) break;
      }
      if (!residual) {
        residual = this.collisionOrder.some(k => spec.colliders[k].side !== 'body' &&
          contact(p[0], p[1], p[2], colliders[k], null, EPS, thickness[i] - this.bindPointOverlap[k][i],
            null, outerNormals?.[i], thicknessOut[i]));
      }
      if (deepest > this.pinchDepth) this.pinched.add(i);
      if (this.pinched.has(i)) {
        this.pinchClearSteps[i] = deepest < this.pinchDepth ? this.pinchClearSteps[i] + 1 : 0;
        if (this.pinchClearSteps[i] >= this.pinchReleaseSubsteps) {
          this.pinched.delete(i);
          this.pinchClearSteps[i] = 0;
        }
      }
      if (wasPinched || this.pinched.has(i) || this.trapped.has(i) || residual) {
        for (let j = 0; j < 3; j++) q[j] = p[j];
      }
    }
  }

  collide(a, b, hit, previous, current, frictionMoves, bounds) {
    const [dx, dy, dz, t, surface, redirected] = hit;
    const dr = (current[6] - previous[6])*(1 - t) + (current[7] - previous[7])*t;
    const movement = surface.map((n, j) => {
      const da = current[j] - previous[j], db = current[j + 3] - previous[j + 3];
      return da + (db - da)*t + n*dr;
    });
    for (const i of [a, b]) {
      if (i < 0 || this.fixed[i]) continue;
      this.move(i, dx, dy, dz);
      if (redirected) {
        const p = this.xp[i];
        p[0] += dx;
        p[1] += dy;
        p[2] += dz;
      }
      includePoint(bounds, this.x[i]);
      frictionMoves[i] = movement;
    }
  }

  boneMatrices() {
    const output = {};
    for (let c = 0; c < this.columns; c++) {
      for (let r = 1; r <= this.rows; r++) {
        const name = this.spec.bones[c][r - 1], i = c*this.stride + r;
        const rest = this.restFrames[i], now = this.frame(this.x, i, rest);
        const bind = this.bind[name];
        const matrix = [];
        for (let col = 0; col < 3; col++) {
          const axis = bind ? unit(bind.slice(col*4, col*4 + 3), [0, 0, 0]) : [0, 1, 2].map(j => +(j === col));
          const weights = rest.map(vector => dot(vector, axis));
          for (let row = 0; row < 3; row++) {
            matrix.push(now[0][row]*weights[0] + now[1][row]*weights[1] + now[2][row]*weights[2]);
          }
          matrix.push(0);
        }
        output[name] = [...matrix, ...this.x[i], 1];
      }
    }
    return output;
  }
}
