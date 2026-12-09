
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

function createRoundedGeometry() {
    const width = 1.8;
    const height = 1.5;
    const depth = 1.5;
    const radius = 0.22;

    let geometry = new THREE.BoxGeometry(width, height, depth, 32, 28, 28);
    const position = geometry.attributes.position;
    const half = new THREE.Vector3(width / 2, height / 2, depth / 2);

    for (let i = 0; i < position.count; i++) {
        const p = new THREE.Vector3(
            position.getX(i),
            position.getY(i),
            position.getZ(i)
        );

        const core = new THREE.Vector3(
            THREE.MathUtils.clamp(p.x, -half.x + radius, half.x - radius),
            THREE.MathUtils.clamp(p.y, -half.y + radius, half.y - radius),
            THREE.MathUtils.clamp(p.z, -half.z + radius, half.z - radius)
        );

        const direction = p.clone().sub(core);

        if (direction.lengthSq() > 0) {
            direction.normalize().multiplyScalar(radius);
            p.copy(core.add(direction));
        }

        position.setXYZ(i, p.x, p.y, p.z);
    }

    geometry = mergeVertices(geometry, 0.0001);
    geometry.computeVertexNormals();

    return geometry;
}

export function createButter(scene) {
    const geometry = createRoundedGeometry();

    const material = new THREE.MeshPhysicalMaterial({
        color: '#f5d77b',
        roughness: 0.3,
        metalness: 0,
        clearcoat: 0.65,
        clearcoatRoughness: 0.22,
        sheen: 0.3,
        sheenColor: '#fff0bd',
        sheenRoughness: 0.5
    });

    const butter = new THREE.Mesh(geometry, material);
    butter.castShadow = true;
    butter.receiveShadow = true;
    scene.add(butter);

    const originalPositions = geometry.attributes.position.array.slice();

    return {
        butter,
        geometry,

        // 原始顶点：蜡皮系统用它计算蜡皮与内芯的相对位移。
        originalPositions,

        // 当前黏土的基础形状。软黏土每次塑形都会更新它。
        shapePositions: originalPositions.slice(),

        originalNormals: geometry.attributes.normal.array.slice(),

        // 保留旧字段，避免其他代码读取时报错。
        plasticDisplacement: new Float32Array(originalPositions.length),

        elasticDents: [],
        activeDent: null,
        currentMode: 'slow',
        pressAmount: 0,
        version: 0
    };
}

function gaussian(distanceSq, radius) {
    return Math.exp(-distanceSq / (radius * radius * 0.55));
}

function rebuildButter(model) {
    const geometry = model.geometry;
    const position = geometry.attributes.position;
    const base = model.shapePositions || model.originalPositions;

    for (let i = 0; i < position.count; i++) {
        const k = i * 3;

        let x = base[k];
        let y = base[k + 1];
        let z = base[k + 2];

        // 快回弹、慢回弹仍然使用弹性凹陷。
        for (const dent of model.elasticDents) {
            const dx = base[k] - dent.point.x;
            const dy = base[k + 1] - dent.point.y;
            const dz = base[k + 2] - dent.point.z;

            const w = gaussian(
                dx * dx + dy * dy + dz * dz,
                dent.radius || 0.58
            );

            const amount = dent.amount * dent.depth * w;

            x += dent.normal.x * amount;
            y += dent.normal.y * amount;
            z += dent.normal.z * amount;

            if (dent.bulge) {
                const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
                const radius = dent.radius || 0.58;
                const ring = Math.exp(
                    -Math.pow(distance - radius * 1.08, 2) / 0.045
                );

                const bulge = dent.amount * dent.bulge * ring;

                x += model.originalNormals[k] * bulge;
                y += model.originalNormals[k + 1] * bulge;
                z += model.originalNormals[k + 2] * bulge;
            }
        }

        // 快回弹、慢回弹的当前按压凹陷。
        const active = model.activeDent;

        if (active) {
            const dx = base[k] - active.point.x;
            const dy = base[k + 1] - active.point.y;
            const dz = base[k + 2] - active.point.z;

            const w = gaussian(
                dx * dx + dy * dy + dz * dz,
                active.radius || 0.58
            );

            const amount = active.strength * active.depth * w;

            x += active.normal.x * amount;
            y += active.normal.y * amount;
            z += active.normal.z * amount;

            const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
            const radius = active.radius || 0.58;

            const ring = Math.exp(
                -Math.pow(distance - radius * 1.08, 2) / 0.045
            );

            const bulge = active.strength * (active.bulge ?? 0.025) * ring;

            x += model.originalNormals[k] * bulge;
            y += model.originalNormals[k + 1] * bulge;
            z += model.originalNormals[k + 2] * bulge;
        }

        position.setXYZ(i, x, y, z);
    }

    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    model.version = (model.version || 0) + 1;
}

// --------------------------------------------------
// 黏土塑形
// --------------------------------------------------

function sculptClay(model, point, outwardNormal, strength, depth, delta) {
    const positions = model.shapePositions;
    const normals = model.originalNormals;

    // 按压方向：从表面向物体内部。
    const inward = outwardNormal.clone().normalize().negate();

    const radius = 0.95;

    // 限制单帧时间，避免切换标签页后突然产生巨大位移。
    const dt = THREE.MathUtils.clamp(delta || 0, 0, 0.05);

    // 按压强度随时间持续积累。
    const pressure = strength * depth * dt * 1.35;

    if (pressure <= 0) return;

    for (let i = 0; i < positions.length / 3; i++) {
        const k = i * 3;

        const dx = positions[k] - point.x;
        const dy = positions[k + 1] - point.y;
        const dz = positions[k + 2] - point.z;

        const distanceSq = dx * dx + dy * dy + dz * dz;
        const weight = gaussian(distanceSq, radius);

        if (weight < 0.001) continue;

        // 顶点相对于按压中心的方向。
        const alongNormal =
            dx * inward.x +
            dy * inward.y +
            dz * inward.z;

        // 从按压方向中剔除法线分量，得到切平面方向。
        let tx = dx - inward.x * alongNormal;
        let ty = dy - inward.y * alongNormal;
        let tz = dz - inward.z * alongNormal;

        const tangentLength = Math.sqrt(tx * tx + ty * ty + tz * tz);

        if (tangentLength > 0.0001) {
            tx /= tangentLength;
            ty /= tangentLength;
            tz /= tangentLength;
        }

        // 中心向内塌陷。
        const pushIn = pressure * 0.58 * weight;

        // 周围的黏土向四周挤开。
        const spread = pressure * 0.95 * weight;

        positions[k] += inward.x * pushIn + tx * spread;
        positions[k + 1] += inward.y * pushIn + ty * spread;
        positions[k + 2] += inward.z * pushIn + tz * spread;
    }

    // 塑形结果直接成为新的基础形状，不会在松手后自动恢复。
    rebuildClayGeometry(model);
}

function rebuildClayGeometry(model) {
    const geometry = model.geometry;
    const position = geometry.attributes.position;
    const base = model.shapePositions;

    position.array.set(base);
    position.needsUpdate = true;

    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();

    model.version = (model.version || 0) + 1;
}

// --------------------------------------------------
// 外部交互接口
// --------------------------------------------------

export function deformButter(
    model,
    localPoint,
    localNormal,
    strength,
    maxDepth,
    delta = 1 / 60
) {
    if (!model || !localPoint || !localNormal) return;

    const s = THREE.MathUtils.clamp(strength, 0, 1);

    // soft = 黏土：持续塑形，形状永久保留。
    if (model.currentMode === 'soft') {
        model.activeDent = null;

        sculptClay(
            model,
            localPoint,
            localNormal,
            s,
            maxDepth,
            delta
        );

        return;
    }

    // fast / slow：保留原有弹性凹陷逻辑。
    const normal = localNormal.clone().normalize().negate();

    model.activeDent = {
        point: localPoint.clone(),
        normal,
        strength: s,
        depth: maxDepth,
        radius: 0.58,
        bulge: model.currentMode === 'slow' ? 0.025 : 0
    };

    rebuildButter(model);
}

export function releaseButter(model) {
    if (!model || !model.activeDent) return;

    const dent = model.activeDent;
    model.activeDent = null;

    // 软黏土已经在按压过程中写入 shapePositions，
    // 所以松手时不需要回弹。
    if (model.currentMode === 'soft') {
        rebuildClayGeometry(model);
        return;
    }

    model.elasticDents.push({
        point: dent.point.clone(),
        normal: dent.normal.clone(),
        depth: dent.depth,
        radius: dent.radius,
        amount: dent.strength,
        start: dent.strength,
        age: 0,
        curve: model.currentMode,
        bulge: dent.bulge
    });

    rebuildButter(model);
}

export function updateButter(model, delta, mode) {
    if (!model) return;

    const dt = THREE.MathUtils.clamp(delta || 0, 0, 0.05);
    model.currentMode = mode || model.currentMode || 'slow';

    // 黏土不回弹，已经塑好的形状保持不变。
    if (model.currentMode === 'soft') {
        return;
    }

    const hadDents = model.elasticDents.length > 0;
    const recovery = model.currentMode === 'fast' ? 12 : 2.2;

    for (const dent of model.elasticDents) {
        if (dent.curve === 'slow') {
            dent.age += dt;

            const hold = 0.3;
            const total = 2.0;

            const t = THREE.MathUtils.clamp(
                (dent.age - hold) / (total - hold),
                0,
                1
            );

            dent.amount = dent.start *
                (1 - t * t * (3 - 2 * t));
        } else {
            dent.amount *= Math.exp(-recovery * dt);
        }
    }

    model.elasticDents = model.elasticDents.filter(
        dent => dent.amount > 0.002
    );

    if (!model.activeDent && hadDents) {
        rebuildButter(model);
    }
}

export function resetButter(model) {
    if (!model) return;

    model.activeDent = null;
    model.elasticDents = [];

    // 重置黏土形状。
    model.shapePositions.set(model.originalPositions);

    model.plasticDisplacement.fill(0);

    const position = model.geometry.attributes.position;
    position.array.set(model.originalPositions);
    position.needsUpdate = true;

    model.geometry.computeVertexNormals();
    model.geometry.computeBoundingSphere();

    model.pressAmount = 0;
    model.version = (model.version || 0) + 1;
}
