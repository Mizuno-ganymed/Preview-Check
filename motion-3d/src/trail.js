import * as THREE from 'three';

/** 選択ボーンの軌跡（ライン＋一定間隔の点）を描画する */
export class MotionTrail {
  constructor(parent) {
    this.parent = parent;
    this.line = null;
    this.dots = null;
  }

  clear() {
    for (const o of [this.line, this.dots]) {
      if (!o) continue;
      o.removeFromParent();
      o.geometry.dispose();
      o.material.dispose();
    }
    this.line = null;
    this.dots = null;
  }

  /**
   * @param {Float32Array} positions xyz が連続した配列
   * @param {number} dotStride       0 なら点を描かない
   * @param {number} size            点の大きさ（ワールド単位）
   */
  build(positions, dotStride = 0, size = 1) {
    this.clear();
    if (!positions || positions.length < 6) return;

    const count = positions.length / 3;

    // グラデーションで時間方向がわかるようにする
    const colors = new Float32Array(positions.length);
    const a = new THREE.Color('#3ad1ff');
    const b = new THREE.Color('#ff6ec7');
    const c = new THREE.Color();
    for (let i = 0; i < count; i++) {
      c.copy(a).lerp(b, i / (count - 1));
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    this.line = new THREE.Line(
      geo,
      new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.95 }),
    );
    this.line.renderOrder = 11;
    this.line.frustumCulled = false;
    this.parent.add(this.line);

    if (dotStride > 0) {
      const pts = [];
      const cols = [];
      for (let i = 0; i < count; i += dotStride) {
        pts.push(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
        cols.push(colors[i * 3], colors[i * 3 + 1], colors[i * 3 + 2]);
      }
      const dgeo = new THREE.BufferGeometry();
      dgeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      dgeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      this.dots = new THREE.Points(
        dgeo,
        new THREE.PointsMaterial({ vertexColors: true, size, sizeAttenuation: true, depthTest: false, transparent: true }),
      );
      this.dots.renderOrder = 12;
      this.dots.frustumCulled = false;
      this.parent.add(this.dots);
    }
  }
}
