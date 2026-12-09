
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function createScene(container) {

    const scene = new THREE.Scene();

    scene.background = null;

    const camera = new THREE.PerspectiveCamera(
        38,
        container.clientWidth / container.clientHeight,
        0.1,
        100
    );

    camera.position.set(3, 2.2, 4.5);
    camera.lookAt(0, 0, 0);

    const renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true
    });

    renderer.setSize(
        container.clientWidth,
        container.clientHeight
    );

    renderer.setPixelRatio(
        Math.min(window.devicePixelRatio, 2)
    );

    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;

    container.appendChild(renderer.domElement);

    // 环境光
    const ambient = new THREE.AmbientLight(
        0xffffff,
        1.8
    );

    scene.add(ambient);

    // 主光源
    const mainLight = new THREE.DirectionalLight(
        0xfff5df,
        3.2
    );

    mainLight.position.set(3, 5, 4);
    mainLight.castShadow = true;

    mainLight.shadow.mapSize.set(2048, 2048);
    mainLight.shadow.camera.left = -4;
    mainLight.shadow.camera.right = 4;
    mainLight.shadow.camera.top = 4;
    mainLight.shadow.camera.bottom = -4;

    scene.add(mainLight);

    // 左侧补光
    const fillLight = new THREE.PointLight(
        0xffd9a6,
        35,
        12
    );

    fillLight.position.set(-3, 2, 2);
    scene.add(fillLight);

    // 背后轮廓光
    const rimLight = new THREE.PointLight(
        0xffffff,
        18,
        10
    );

    rimLight.position.set(0, 3, -3);
    scene.add(rimLight);

    // 地面
    const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(200, 200),
        new THREE.MeshStandardMaterial({
            color: '#eaddca',
            roughness: 1
        })
    );

    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.77;
    floor.receiveShadow = true;

    scene.add(floor);

    // 镜头控制
    const controls = new OrbitControls(
        camera,
        renderer.domElement
    );

    controls.enableDamping = true;
    controls.dampingFactor = 0.07;

    controls.enablePan = false;

    controls.minDistance = 3;
    controls.maxDistance = 7;

    controls.target.set(0, 0, 0);

    return {
        scene,
        camera,
        renderer,
        controls
    };
}
