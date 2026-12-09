import * as THREE from 'three';

// ---------------------------------------------------------------------------
// 多层蜡皮系统
// - 每一层都是独立的一套碎片：随机种子、碎片数量、边界各不相同
// - 每一层有自己的材质和颜色（由外到内：琥珀、珊瑚红、粉、淡紫、薄荷）
// - 所有层同时存在；内层在外层开始松动/脱落后才显示（exposed）
// ---------------------------------------------------------------------------

const DEFAULT_THICKNESS = 0.024;
const DEFAULT_SINK = 0.006;
// gap 必须大于 sink，否则外层底面会与内层顶面共面，出现闪烁（z-fighting）。
const DEFAULT_GAP = 0.009;
const DEFAULT_LAYER_COUNT = 1;
export const WAX_MAX_LAYERS = 5;

const LAYER_COLORS = ['#b8793a', '#d9694a', '#e58fa3', '#b9a2d6', '#8fc3b0'];
// 每层碎片数量不同，让各层的边界不会重合。
const LAYER_SHARD_COUNTS = [96, 70, 112, 80, 104];
const LAYER_SEED_BASE = 20240;

// 蜡片以区域平均位移为主、少量局部形变为辅：硬脆薄壳，而不是软黄油。
const LOCAL_FLEX = 0.16;
const PLATE_MOTION = 1 - LOCAL_FLEX;
const SHRINK = 1; // 蜡片边缘留出极细缝，形成拼片边界。

// 蜡皮使用独立的哑光、细颗粒表面，不借用黄油的光滑质感。
function makeWaxGrainTexture() {
    const size = 128;
    const data = new Uint8Array(size * size * 4);
    let seed = 73129; // 固定种子，保证每次重建纹理一致。
    for (let i = 0; i < size * size; i++) {
        seed = (seed * 16807) % 2147483647;
        const grain = 178 + (seed % 70);
        const k = i * 4;
        data[k] = grain;
        data[k + 1] = grain;
        data[k + 2] = grain;
        data[k + 3] = 255;
    }
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(3, 3);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.needsUpdate = true;
    return texture;
}

const WAX_GRAIN = makeWaxGrainTexture();

// 透明蜡皮的深度预通道：先写入整块蜡片的可见深度，但不写颜色。
// 这样后续透明颜色通道只绘制最外侧可见面，减少相邻蜡片侧壁重复混合形成的接缝。
const WAX_DEPTH_MATERIAL = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    toneMapped: false
});

function createWaxMaterial(color) {
    return new THREE.MeshPhysicalMaterial({
        color,
        roughness: 0.64,
        roughnessMap: WAX_GRAIN,
        bumpMap: WAX_GRAIN,
        bumpScale: 0.012,
        metalness: 0,
        clearcoat: 0.16,
        clearcoatRoughness: 0.48,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.5,

        
    });
}

// 带种子的随机数，保证同一层每次重建布局一致，不同层布局不同。
function makeRng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const vec = (arr, i) => new THREE.Vector3(arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]);

function edgeKey(a, b) {
    return a < b ? `${a}_${b}` : `${b}_${a}`;
}

// 用黄油“原始”几何（未形变）建立三角形和边的邻接，所有层共用，只算一次。
// 这样即使在黄油被压凹时重建蜡层，布局也不会把凹陷烤进去。
function buildMeshData(positions, normals, index) {
    const indexArray = index ? index.array : null;
    const count = indexArray ? indexArray.length / 3 : positions.length / 9;
    const triangles = [];
    const edgeOwners = new Map();

    for (let t = 0; t < count; t++) {
        const ids = indexArray
            ? [indexArray[t * 3], indexArray[t * 3 + 1], indexArray[t * 3 + 2]]
            : [t * 3, t * 3 + 1, t * 3 + 2];

        const center = new THREE.Vector3();
        for (const id of ids) {
            center.x += positions[id * 3];
            center.y += positions[id * 3 + 1];
            center.z += positions[id * 3 + 2];
        }
        center.multiplyScalar(1 / 3);
        triangles.push({ ids, center, index: t });

        for (let j = 0; j < 3; j++) {
            const a = ids[j];
            const b = ids[(j + 1) % 3];
            const key = edgeKey(a, b);
            if (!edgeOwners.has(key)) edgeOwners.set(key, []);
            edgeOwners.get(key).push({ triangle: t, a, b });
        }
    }

    return { positions, normals, triangles, edgeOwners };
}

// 带随机权重的最远点采样：种子点尽量均匀，但每一层的分布都不同。
function chooseSeeds(items, wanted, rng) {
    const n = items.length;
    if (!n) return [];

    const target = Math.min(wanted, n);
    const weight = new Float32Array(n);
    for (let i = 0; i < n; i++) weight[i] = rng ? 0.55 + 0.9 * rng() : 1;

    const first = rng ? Math.floor(rng() * n) : 0;
    const seeds = [first];
    const selected = new Uint8Array(n);
    selected[first] = 1;
    const nearest = new Float32Array(n).fill(Infinity);

    while (seeds.length < target) {
        const c = items[seeds[seeds.length - 1]].center;
        let best = -1;
        let bestScore = -1;

        for (let i = 0; i < n; i++) {
            const d = items[i].center.distanceToSquared(c);
            if (d < nearest[i]) nearest[i] = d;
            if (selected[i]) continue;
            const score = nearest[i] * weight[i];
            if (score > bestScore) {
                bestScore = score;
                best = i;
            }
        }

        if (best < 0) break;
        selected[best] = 1;
        seeds.push(best);
    }
    return seeds;
}

// 按“加权最近种子”分配三角形，得到不规则、互不相同的蜡片区域。
function partitionTriangles(triangles, wanted, rng) {
    const seeds = chooseSeeds(triangles, wanted, rng);
    const centers = seeds.map(i => triangles[i].center);
    const scale = seeds.map(() => 0.65 + rng() * 0.9);
    const shardOf = new Int32Array(triangles.length);

    for (let t = 0; t < triangles.length; t++) {
        const c = triangles[t].center;
        let best = 0;
        let bestD = Infinity;
        for (let i = 0; i < centers.length; i++) {
            const d = c.distanceToSquared(centers[i]) * scale[i];
            if (d < bestD) {
                bestD = d;
                best = i;
            }
        }
        shardOf[t] = best;
    }
    return { shardOf, count: seeds.length };
}

function makeShard(triangleGroup, positionsArr, normalsArr, thickness, sink, layerOffset, home, normal, material) {
    const positions = [];
    const normals = [];
    const bindIndices = [];
    const indices = [];
    const boundary = new Map();

    function addVertex(sourceId, offset, sign) {
        const p = vec(positionsArr, sourceId);
        const n = vec(normalsArr, sourceId).normalize();
        p.addScaledVector(n, offset).sub(home);

        const id = positions.length / 3;
        positions.push(p.x, p.y, p.z);
        normals.push(n.x * sign, n.y * sign, n.z * sign);
        bindIndices.push(sourceId);
        return id;
    }

    for (const tri of triangleGroup) {
        const ids = tri.ids;
        const top = ids.map(id => addVertex(id, layerOffset + thickness, 1));
        indices.push(top[0], top[1], top[2]);

        const bottom = ids.map(id => addVertex(id, layerOffset - sink, -1));
        indices.push(bottom[2], bottom[1], bottom[0]);

        for (let j = 0; j < 3; j++) {
            const a = ids[j];
            const b = ids[(j + 1) % 3];
            const key = edgeKey(a, b);
            if (!boundary.has(key)) boundary.set(key, { a, b, count: 0 });
            boundary.get(key).count++;
        }
    }

    // 封闭每块蜡片的断面，裂开时能看到真实厚度。
    for (const edge of boundary.values()) {
        if (edge.count !== 1) continue;

        const ta = addVertex(edge.a, layerOffset + thickness, 1);
        const tb = addVertex(edge.b, layerOffset + thickness, 1);
        const ba = addVertex(edge.a, layerOffset - sink, -1);
        const bb = addVertex(edge.b, layerOffset - sink, -1);

        indices.push(ta, ba, bb);
        indices.push(ta, bb, tb);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals(); // 平面法线：每片有硬质折面
    geometry.computeBoundingSphere();

    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // 蜡片顶点每帧在 CPU 里更新，包围球不跟着重算，所以关闭视锥裁剪。
    mesh.frustumCulled = false;
    mesh.position.copy(home);
    mesh.renderOrder = 0;

    // 与蜡片共用几何和变换的深度预通道。
    // 它先于透明颜色通道绘制，只写深度、不写颜色；脱落时会随蜡片一起运动。
    const depthMesh = new THREE.Mesh(geometry, WAX_DEPTH_MATERIAL);
    depthMesh.name = 'wax-shard-depth';
    depthMesh.renderOrder = -0.2;
    depthMesh.frustumCulled = false;
    depthMesh.castShadow = false;
    depthMesh.receiveShadow = false;
    mesh.add(depthMesh);
    mesh.userData = {
        homePosition: home.clone(),
        homeQuaternion: new THREE.Quaternion(),
        bindIndices: Int32Array.from(bindIndices),
        uniqueIds: Int32Array.from(new Set(bindIndices)),
        surfaceNormal: normal.clone(),
        originalPositions: geometry.attributes.position.array.slice(),
        detached: false,
        stage: 0,
        damage: 0,
        plateId: -1,
        layerIndex: -1,
        shardId: -1,
        center: home.clone(),
        velocity: new THREE.Vector3(),
        angularVelocity: new THREE.Vector3(),
        landed: false,
        restTime: 0,
        restQuaternion: new THREE.Quaternion()
    };
    return mesh;
}

// 把相邻的蜡片归并成“大板”：裂纹先让大板整体松动，再让小蜡片脱落。
function assignPlates(shards, rng, plateCount) {
    if (!shards.length) return [];
    const seeds = chooseSeeds(
        shards.map(s => ({ center: s.userData.center })),
        Math.min(plateCount, shards.length),
        rng
    );

    const plates = seeds.map((seed, id) => ({
        id,
        center: new THREE.Vector3(),  // 板块中心（含层偏移），翘起时的旋转支点
        surface: new THREE.Vector3(), // 板块中心（黄油表面上），用于距离判断
        seedCenter: shards[seed].userData.center.clone(),
        shards: [],
        damage: 0,
        loose: false,
        axis: null
    }));

    for (const shard of shards) {
        let nearest = 0;
        let bestD = Infinity;
        for (let i = 0; i < plates.length; i++) {
            const d = shard.userData.center.distanceToSquared(plates[i].seedCenter);
            if (d < bestD) {
                bestD = d;
                nearest = i;
            }
        }
        shard.userData.plateId = nearest;
        plates[nearest].shards.push(shard);
        plates[nearest].center.add(shard.userData.homePosition);
        plates[nearest].surface.add(shard.userData.center);
    }

    for (const plate of plates) {
        if (!plate.shards.length) continue;
        plate.center.divideScalar(plate.shards.length);
        plate.surface.divideScalar(plate.shards.length);
    }
    return plates;
}

function buildLayer(wax, layerIndex, layerOffset) {
    const data = wax.meshData;
    const rng = makeRng(LAYER_SEED_BASE + layerIndex * 7919);
    const wanted = LAYER_SHARD_COUNTS[layerIndex % LAYER_SHARD_COUNTS.length];
    const { shardOf, count } = partitionTriangles(data.triangles, wanted, rng);

    const groups = Array.from({ length: count }, () => []);
    for (let t = 0; t < data.triangles.length; t++) {
        groups[shardOf[t]].push(data.triangles[t]);
    }

    const color = wax.colors[layerIndex % wax.colors.length];
    const material = createWaxMaterial(color);
    const shell = new THREE.Group();
    shell.name = `wax-layer-${layerIndex}`;
    const shards = [];
    const shardById = new Array(groups.length).fill(null);

    for (let id = 0; id < groups.length; id++) {
        const tris = groups[id];
        if (!tris.length) continue;

        const surface = new THREE.Vector3();
        const normal = new THREE.Vector3();
        let normalCount = 0;

        for (const tri of tris) {
            surface.add(tri.center);
            for (const vertexId of tri.ids) {
                normal.add(vec(data.normals, vertexId).normalize());
                normalCount++;
            }
        }
        surface.divideScalar(tris.length);
        normal.divideScalar(Math.max(1, normalCount)).normalize();

        const home = surface.clone().addScaledVector(normal, layerOffset);
        const shard = makeShard(
            tris, data.positions, data.normals,
            wax.thickness, wax.sink, layerOffset, home, normal, material
        );
        shard.userData.center = surface;
        shard.userData.layerIndex = layerIndex;
        shard.userData.shardId = id;

        // 碎片中心附近的三角形编号：用来判断这块碎片上方的外层碎片是否已经脱落。
        let centerTri = tris[0].index;
        let centerD = Infinity;
        for (const tri of tris) {
            const d = tri.center.distanceToSquared(surface);
            if (d < centerD) {
                centerD = d;
                centerTri = tri.index;
            }
        }
        shard.userData.centerTri = centerTri;

        shardById[id] = shard;
        shell.add(shard);
        shards.push(shard);
    }

    // 用共享边建立邻接。
    const links = [];
    const linkSet = new Set();
    for (const owners of data.edgeOwners.values()) {
        if (owners.length !== 2) continue;
        const a = shardOf[owners[0].triangle];
        const b = shardOf[owners[1].triangle];
        if (a === b) continue;
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const key = `${lo}:${hi}`;
        if (linkSet.has(key)) continue;
        linkSet.add(key);
        links.push({ a: lo, b: hi, damage: 0 });
    }

    const plateCount = THREE.MathUtils.clamp(Math.round(shards.length / 12), 6, 10);
    const plates = assignPlates(shards, rng, plateCount);

    return {
        index: layerIndex,
        offset: layerOffset,
        shell,
        shards,
        shardById,       // 碎片编号 -> 碎片
        shardOfTriangle: shardOf, // 三角形编号 -> 碎片编号
        links,
        plates,
        material,
        toughness: 0.9 + rng() * 0.25, // 每层略有韧性差异
        exposed: layerIndex === 0,     // 只有被露出的层才显示、才更新形变
        stale: false,                  // 被露出前错过了黄油形变，露出时补一次
        detachedCount: 0
    };
}

export function createWaxSystem(scene, butterModel) {
    const wax = {
        scene,
        butter: butterModel.butter,
        butterModel,
        baseGeometry: butterModel.geometry,
        originalButterPositions: butterModel.originalPositions.slice(),
        meshData: buildMeshData(
            butterModel.originalPositions,
            butterModel.originalNormals,
            butterModel.geometry.index
        ),
        layers: [],
        shards: [],
        links: [],
        plates: [],
        shell: null,
        layerCount: DEFAULT_LAYER_COUNT,
        gap: DEFAULT_GAP,
        thickness: DEFAULT_THICKNESS,
        sink: DEFAULT_SINK,
        colors: LAYER_COLORS.slice(),
        revision: 0,
        activeLayerIndex: 0,
        deformVersion: -1,
        _delta: null
    };
    setWaxLayers(wax, DEFAULT_LAYER_COUNT);
    return wax;
}

function disposeLayers(wax) {
    for (const layer of wax.layers) {
        for (const shard of layer.shards) {
            if (shard.parent) shard.parent.remove(shard);
            shard.geometry.dispose();
        }
        if (layer.shell.parent) layer.shell.parent.remove(layer.shell);
        layer.material.dispose();
    }
    wax.layers = [];
    wax.shards = [];
    wax.links = [];
    wax.plates = [];
    wax.shell = null;
}

export function setWaxLayers(wax, requestedCount) {
    if (!wax) return;
    const count = THREE.MathUtils.clamp(Math.floor(requestedCount) || 1, 1, WAX_MAX_LAYERS);

    disposeLayers(wax);
    wax.layerCount = count;
    wax.activeLayerIndex = 0;
    wax.revision++;
    wax.deformVersion = -1; // 强制下一次 deformWax 重新贴合黄油

    for (let i = 0; i < count; i++) {
        // index 0 是最外层；index count-1 是贴近黄油的最内层。
        const offset = wax.gap + (count - 1 - i) * (wax.thickness + wax.gap);
        const layer = buildLayer(wax, i, offset);
        layer.shell.visible = layer.exposed;
        wax.butter.add(layer.shell);
        wax.layers.push(layer);
    }

    const outer = wax.layers[0];
    wax.shards = outer.shards;
    wax.links = outer.links;
    wax.plates = outer.plates;
    wax.shell = outer.shell;
}

export function setWaxGap(wax, gap) {
    // 下限必须大于 sink，避免层间共面。
    wax.gap = THREE.MathUtils.clamp(gap, wax.sink + 0.001, 0.025);
    setWaxLayers(wax, wax.layerCount);
}

export function setWaxThickness(wax, thickness) {
    wax.thickness = THREE.MathUtils.clamp(thickness, 0.008, 0.045);
    setWaxLayers(wax, wax.layerCount);
}

// 设置某一层的颜色（index 从 0 = 最外层开始）。
export function setWaxColor(wax, color, index = 0) {
    wax.colors[index] = color;
    const layer = wax.layers[index];
    if (layer) layer.material.color.set(color);
}

// 外层开始松动或脱落后，把下一层露出来。
export function exposeLayer(layer) {
    if (!layer || layer.exposed) return;
    layer.exposed = true;
    layer.shell.visible = true;
    layer.stale = true;
}

// 每帧只算一次黄油每个顶点的位移，所有蜡片共用。
function computeButterDelta(wax) {
    const src = wax.butter.geometry.attributes.position.array;
    const orig = wax.originalButterPositions;
    let delta = wax._delta;
    if (!delta || delta.length !== src.length) {
        delta = wax._delta = new Float32Array(src.length);
    }
    for (let i = 0; i < src.length; i++) delta[i] = src[i] - orig[i];
    return delta;
}

function updateBoundShard(shard, delta) {
    const data = shard.userData;
    if (data.detached) return;

    const bind = data.bindIndices;
    const unique = data.uniqueIds;
    const base = data.originalPositions;
    const target = shard.geometry.attributes.position;
    const out = target.array;

    // 整块蜡片所绑定区域的平均位移：蜡片主体跟随它，只有少量局部形变传过来。
    let ax = 0, ay = 0, az = 0;
    for (let u = 0; u < unique.length; u++) {
        const k = unique[u] * 3;
        ax += delta[k];
        ay += delta[k + 1];
        az += delta[k + 2];
    }
    if (unique.length) {
        ax /= unique.length;
        ay /= unique.length;
        az /= unique.length;
    }
    ax *= PLATE_MOTION;
    ay *= PLATE_MOTION;
    az *= PLATE_MOTION;

    for (let i = 0; i < bind.length; i++) {
        const k = bind[i] * 3;
        const j = i * 3;
        out[j] = base[j] * SHRINK + ax + delta[k] * LOCAL_FLEX;
        out[j + 1] = base[j + 1] * SHRINK + ay + delta[k + 1] * LOCAL_FLEX;
        out[j + 2] = base[j + 2] * SHRINK + az + delta[k + 2] * LOCAL_FLEX;
    }

    target.needsUpdate = true;
    // 不复制黄油的平滑法线，保留蜡片自身的平面法线。
}

export function deformWax(wax) {
    if (!wax || !wax.butter) return;

    // 黄油没有变化（版本号不变）就不用重新计算；没被露出的层只做标记。
    const version = wax.butterModel.version || 0;
    const changed = version !== wax.deformVersion;
    let delta = null;

    for (const layer of wax.layers) {
        if (!layer.exposed) {
            if (changed) layer.stale = true;
            continue;
        }
        if (!changed && !layer.stale) continue;

        if (!delta) delta = computeButterDelta(wax);
        for (const shard of layer.shards) updateBoundShard(shard, delta);
        layer.stale = false;
    }

    wax.deformVersion = version;
}

// 调用前应先 clearWaxCracks（把脱落的碎片放回蜡层）。
export function resetWax(wax) {
    if (!wax) return;
    const delta = computeButterDelta(wax);

    wax.layers.forEach((layer, i) => {
        layer.exposed = i === 0;
        layer.shell.visible = layer.exposed;
        layer.stale = false;
        layer.detachedCount = 0;

        for (const shard of layer.shards) {
            if (shard.userData.detached) continue;
            shard.userData.stage = 0;
            shard.userData.damage = 0;
            shard.position.copy(shard.userData.homePosition);
            shard.quaternion.copy(shard.userData.homeQuaternion);
            updateBoundShard(shard, delta);
        }
        for (const link of layer.links) link.damage = 0;
        for (const plate of layer.plates) {
            plate.damage = 0;
            plate.loose = false;
        }
    });

    wax.activeLayerIndex = 0;
    wax.deformVersion = wax.butterModel.version || 0;
}