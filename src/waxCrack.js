import * as THREE from 'three';
import { exposeLayer } from './waxSystem.js';

// ---------------------------------------------------------------------------
// 多层蜡皮裂纹系统
// - 损伤只作用于“指针下方最外面、仍有碎片的那一层”
// - 外层板块一松动/脱落，下一层就露出来；露出的洞里继续按压，就会伤到下一层
// - 脱落的碎片独立运动，落在地面或黄油顶面后静止，再缩小消失（不会无限累积）
// ---------------------------------------------------------------------------

const PLATE_LOOSE_THRESHOLD = 0.25;
const SHARD_BREAK_THRESHOLD = 0.68;

const PLATE_RADIUS = 0.82;
const SHARD_RADIUS = 0.68;
const DAMAGE_RATE = 2.35;

const GRAVITY = 2.4;
const DEFAULT_FLOOR_Y = -0.77; // 与 scene.js 的地面高度一致
const LAND_CLEARANCE = 0.03;
const REST_LIFETIME = 1.8;     // 落地后停留多久开始缩小
const SHRINK_TIME = 0.7;       // 缩小到消失的时间

const _up = new THREE.Vector3(0, 1, 0);
const _down = new THREE.Vector3(0, -1, 0);
const _normal = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _rot = new THREE.Quaternion();
const _rel = new THREE.Vector3();
const _worldPos = new THREE.Vector3();
const _worldQuat = new THREE.Quaternion();
const _worldPoint = new THREE.Vector3();
const _direction = new THREE.Vector3();

export function createWaxCrackSystem(scene, wax, options = {}) {
    wax.butter.updateWorldMatrix(true, false);
    const bounds = new THREE.Box3()
        .setFromArray(wax.originalButterPositions)
        .applyMatrix4(wax.butter.matrixWorld);

    return {
        scene,
        wax,
        sourceLayers: wax.layers,
        layerStates: wax.layers.map(createLayerState),
        flyingShards: [],
        completed: false,
        floorY: options.floorY ?? DEFAULT_FLOOR_Y,
        bounds
    };
}

function createLayerState(layer, index) {
    return { index, layer, plates: layer.plates };
}

// 滑块重新生成蜡皮时，同步重建所有层的状态。
function ensureCurrentLayers(crackSystem) {
    if (crackSystem.sourceLayers === crackSystem.wax.layers) return;

    for (const shard of crackSystem.flyingShards) {
        if (shard.parent) shard.parent.remove(shard);
    }
    crackSystem.flyingShards = [];

    crackSystem.layerStates = crackSystem.wax.layers.map(createLayerState);
    crackSystem.sourceLayers = crackSystem.wax.layers;
    crackSystem.completed = false;
}

function isLayerBroken(state) {
    if (!state || !state.layer.shards.length) return true;
    return state.layer.shards.every(shard => shard.userData.detached);
}

function updateCompletion(crackSystem) {
    crackSystem.completed = crackSystem.layerStates.every(isLayerBroken);
}

// 外层有板块松动或碎片脱落时，露出下一层。
function exposeNext(crackSystem, layerIndex) {
    exposeLayer(crackSystem.wax.layers[layerIndex + 1]);
}

function getInfluence(distance, radius) {
    if (distance >= radius) return 0;
    return Math.exp(-(distance * distance) / (radius * radius * 0.55));
}

// 指针下方最近的三角形（用黄油原始几何的三角形中心）。
function nearestTriangle(crackSystem, point) {
    const triangles = crackSystem.wax.meshData.triangles;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < triangles.length; i++) {
        const d = triangles[i].center.distanceToSquared(point);
        if (d < bestD) {
            bestD = d;
            best = i;
        }
    }
    return best;
}

// 从最外层开始找：指针正下方这一层的碎片还在，就是这一层受损；
// 碎片已经脱落（有了洞），才轮到下一层。
function findTargetState(crackSystem, point) {
    const tri = nearestTriangle(crackSystem, point);
    for (const state of crackSystem.layerStates) {
        const layer = state.layer;
        if (!layer.exposed) break;
        const shard = layer.shardById[layer.shardOfTriangle[tri]];
        if (shard && !shard.userData.detached) return state;
    }
    return null;
}

// 内层碎片只有在它上方的所有外层碎片都脱落后，才允许脱落（不会从完好的外层下面穿出来）。
function isShardExposed(crackSystem, state, shard) {
    const tri = shard.userData.centerTri;
    for (let j = 0; j < state.index; j++) {
        const outer = crackSystem.layerStates[j].layer;
        const cover = outer.shardById[outer.shardOfTriangle[tri]];
        if (cover && !cover.userData.detached) return false;
    }
    return true;
}

// 大板先作为一个整体翘起。
function updatePlateStress(state) {
    for (const plate of state.plates) {
        if (!plate.loose) continue;

        const amount = THREE.MathUtils.clamp(plate.damage, 0, 1);
        // 内层翘起幅度减半，避免顶穿上面的外层。
        const depthScale = state.index === 0 ? 1 : 0.5;
        const lift = (0.018 + amount * 0.035) * depthScale;
        const tilt = (0.025 + amount * 0.12) * depthScale;

        if (!plate.axis) {
            const li = state.index;
            plate.axis = new THREE.Vector3(
                Math.sin(plate.id * 12.37 + li * 3.1),
                Math.cos(plate.id * 8.91 + li * 1.7),
                Math.sin(plate.id * 4.73 + li * 2.3)
            ).normalize();
        }
        _rot.setFromAxisAngle(plate.axis, tilt);

        for (const shard of plate.shards) {
            if (shard.userData.detached) continue;

            _rel.copy(shard.userData.homePosition).sub(plate.center).applyQuaternion(_rot);
            shard.position.copy(plate.center).add(_rel);
            shard.position.addScaledVector(shard.userData.surfaceNormal, lift);
            shard.quaternion.copy(shard.userData.homeQuaternion).multiply(_rot);
            shard.userData.stage = 1;
        }
    }
}

function detachShard(crackSystem, shard, localPoint) {
    const data = shard.userData;
    if (data.detached) return;

    const butter = crackSystem.wax.butter;

    shard.updateWorldMatrix(true, false);
    shard.getWorldPosition(_worldPos);
    shard.getWorldQuaternion(_worldQuat);

    _worldPoint.copy(localPoint);
    if (butter) butter.localToWorld(_worldPoint);

    // 从蜡皮组中脱离，保留当前世界变换，避免位置跳变。
    crackSystem.scene.attach(shard);
    shard.position.copy(_worldPos);
    shard.quaternion.copy(_worldQuat);

    _direction.copy(_worldPos).sub(_worldPoint);
    if (_direction.lengthSq() < 0.0001) {
        _direction.copy(data.surfaceNormal);
        if (butter) _direction.transformDirection(butter.matrixWorld);
    }
    _direction.normalize();

    data.velocity.copy(_direction).multiplyScalar(0.22);
    data.velocity.y += 0.08;
    data.angularVelocity.set(
        THREE.MathUtils.randFloat(-1.8, 1.8),
        THREE.MathUtils.randFloat(-1.8, 1.8),
        THREE.MathUtils.randFloat(-1.8, 1.8)
    );

    data.detached = true;
    data.stage = 2;
    data.landed = false;
    data.restTime = 0;

    const layer = crackSystem.wax.layers[data.layerIndex];
    if (layer) layer.detachedCount++;
    exposeNext(crackSystem, data.layerIndex);

    crackSystem.flyingShards.push(shard);
}

export function triggerWaxCrack(crackSystem, localPoint, localNormal, strength = 0.016) {
    if (!crackSystem || !localPoint) return;

    ensureCurrentLayers(crackSystem);
    if (crackSystem.completed) return;

    const dt = Math.max(0, strength);
    if (dt <= 0) return;

    const state = findTargetState(crackSystem, localPoint);
    if (!state) return;

    const rate = DAMAGE_RATE / state.layer.toughness;
    let detachedAny = false;

    // 第一阶段：大板边缘逐渐松动
    for (const plate of state.plates) {
        if (plate.loose) continue;

        const influence = getInfluence(plate.surface.distanceTo(localPoint), PLATE_RADIUS);
        if (influence <= 0) continue;

        plate.damage += dt * rate * influence;

        if (plate.damage >= PLATE_LOOSE_THRESHOLD) {
            plate.loose = true;
            for (const shard of plate.shards) shard.userData.stage = 1;
            exposeNext(crackSystem, state.index);
        }
    }

    // 第二阶段：已松动的板块上，局部小蜡片继续受损并脱落
    for (const plate of state.plates) {
        if (!plate.loose) continue;

        for (const shard of plate.shards) {
            if (shard.userData.detached) continue;
            if (state.index > 0 && !isShardExposed(crackSystem, state, shard)) continue;

            const influence = getInfluence(shard.userData.center.distanceTo(localPoint), SHARD_RADIUS);
            if (influence <= 0) continue;

            shard.userData.damage += dt * rate * influence;

            if (shard.userData.damage >= SHARD_BREAK_THRESHOLD) {
                detachShard(crackSystem, shard, localPoint);
                detachedAny = true;
            }
        }
    }

    updatePlateStress(state);

    if (detachedAny) updateCompletion(crackSystem);
}

// 脱落碎片的落脚高度：黄油顶面上方就落在顶面，其余落在地面。
function supportHeight(crackSystem, position) {
    const b = crackSystem.bounds;
    const onTop =
        position.x > b.min.x && position.x < b.max.x &&
        position.z > b.min.z && position.z < b.max.z &&
        position.y > b.max.y - 0.08;
    return (onTop ? b.max.y : crackSystem.floorY) + LAND_CLEARANCE;
}

function landShard(shard, floor) {
    const data = shard.userData;
    data.landed = true;
    data.restTime = 0;
    data.groundY = floor;
    shard.position.y = floor;

    // 落地后把碎片摆平：保留当前朝向（偏航），只把法线扭到朝上或朝下。
    _normal.copy(data.surfaceNormal).applyQuaternion(shard.quaternion);
    const target = _normal.y >= 0 ? _up : _down;
    _quat.setFromUnitVectors(_normal, target);
    data.restQuaternion.copy(_quat).multiply(shard.quaternion);

    data.velocity.x *= 0.35;
    data.velocity.z *= 0.35;
    data.velocity.y = 0;
}

// 返回 false 表示这块碎片已经缩没了，可以从飞行列表移除。
function settleShard(shard, dt) {
    const data = shard.userData;
    data.restTime += dt;

    shard.quaternion.slerp(data.restQuaternion, 1 - Math.exp(-12 * dt));
    shard.position.x += data.velocity.x * dt;
    shard.position.z += data.velocity.z * dt;
    shard.position.y = data.groundY;
    data.velocity.multiplyScalar(Math.exp(-7 * dt));

    if (data.restTime > REST_LIFETIME) {
        const s = 1 - (data.restTime - REST_LIFETIME) / SHRINK_TIME;
        if (s <= 0.02) return false;
        shard.scale.setScalar(s);
    }
    return true;
}

export function updateWaxCracks(crackSystem, delta) {
    if (!crackSystem) return;

    ensureCurrentLayers(crackSystem);

    const flying = crackSystem.flyingShards;
    if (!flying.length) return;

    const dt = Math.min(Math.max(delta, 0), 0.05);

    for (let i = flying.length - 1; i >= 0; i--) {
        const shard = flying[i];
        if (!shard.parent) {
            flying.splice(i, 1);
            continue;
        }

        const data = shard.userData;

        if (data.landed) {
            if (!settleShard(shard, dt)) {
                // 缩没了：移出场景（重置时会重新挂回蜡层）。
                shard.parent.remove(shard);
                flying.splice(i, 1);
            }
            continue;
        }

        const velocity = data.velocity;
        const angular = data.angularVelocity;

        velocity.y -= GRAVITY * dt;
        shard.position.addScaledVector(velocity, dt);
        shard.rotation.x += angular.x * dt;
        shard.rotation.y += angular.y * dt;
        shard.rotation.z += angular.z * dt;
        velocity.multiplyScalar(Math.pow(0.985, dt * 60));

        const floor = supportHeight(crackSystem, shard.position);
        if (shard.position.y <= floor && velocity.y < 0) {
            landShard(shard, floor);
        }
    }
}

export function clearWaxCracks(crackSystem) {
    if (!crackSystem) return;

    ensureCurrentLayers(crackSystem);

    for (const shard of crackSystem.flyingShards) {
        if (shard.parent) shard.parent.remove(shard);
    }
    crackSystem.flyingShards = [];
    crackSystem.completed = false;

    for (const state of crackSystem.layerStates) {
        const layer = state.layer;

        for (const plate of state.plates) {
            plate.damage = 0;
            plate.loose = false;
        }

        layer.exposed = state.index === 0;
        layer.shell.visible = layer.exposed;
        layer.stale = true;
        layer.detachedCount = 0;

        for (const shard of layer.shards) {
            const data = shard.userData;

            data.detached = false;
            data.damage = 0;
            data.stage = 0;
            data.landed = false;
            data.restTime = 0;

            shard.visible = true;
            shard.scale.setScalar(1);
            shard.position.copy(data.homePosition);
            shard.quaternion.copy(data.homeQuaternion);

            data.velocity.set(0, 0, 0);
            data.angularVelocity.set(0, 0, 0);

            const position = shard.geometry.attributes.position;
            position.array.set(data.originalPositions);
            position.needsUpdate = true;

            if (shard.parent !== layer.shell) layer.shell.add(shard);
        }

        for (const link of layer.links || []) link.damage = 0;
    }
}

export function disposeWaxCrackSystem(crackSystem) {
    if (!crackSystem) return;
    clearWaxCracks(crackSystem);
}