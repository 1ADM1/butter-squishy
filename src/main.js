import * as THREE from 'three';
import './style.css';
import { createScene } from './scene.js';
import { createButter } from './butter.js';
import { createWaxSystem, setWaxLayers, WAX_MAX_LAYERS } from './waxSystem.js';
import { createWaxCrackSystem, updateWaxCracks } from './waxCrack.js';
import { setupInteraction } from './interaction.js';

const container = document.getElementById('scene-container');
const { scene, camera, renderer, controls } = createScene(container);
const butterModel = createButter(scene);
const wax = createWaxSystem(scene, butterModel);
const crackSystem = createWaxCrackSystem(scene, wax);
const interaction = setupInteraction(renderer, camera, controls, butterModel, wax, crackSystem);

// 手感按钮沿用原界面。
const feelButtons = document.querySelectorAll('.feel-card');
feelButtons.forEach(button => {
    button.addEventListener('click', () => {
        interaction.setMode(button.dataset.mode);
        feelButtons.forEach(item => item.classList.remove('active'));
        button.classList.add('active');
    });
});

// 多层蜡皮：每层独立碎片和颜色，由外到内一层层碎开，最后露出黄油。
const DEFAULT_LAYERS = 3;
const layerSlider = document.getElementById('layer-slider');
const layerValue = document.getElementById('layer-value');
if (layerSlider) {
    layerSlider.min = '1';
    layerSlider.max = String(WAX_MAX_LAYERS);
    layerSlider.step = '1';
    layerSlider.value = String(DEFAULT_LAYERS);

    let appliedLayers = 0;

    function updateLayerDisplay() {
        const parsed = parseInt(layerSlider.value, 10) || 1;
        const value = Math.min(Math.max(parsed, 1), WAX_MAX_LAYERS);
        layerSlider.value = String(value);
        if (layerValue) layerValue.textContent = String(value);

        const percent = ((value - 1) / (WAX_MAX_LAYERS - 1)) * 100;
        layerSlider.style.background = `linear-gradient(to right, #c7a579 0%, #c7a579 ${percent}%, #e6d8c7 ${percent}%, #e6d8c7 100%)`;

        // 层数真正变化时才重建蜡层，并把黄油和碎片一起重置。
        if (value !== appliedLayers) {
            appliedLayers = value;
            setWaxLayers(wax, value);
            interaction.reset();
        }
    }

    layerSlider.addEventListener('input', updateLayerDisplay);
    updateLayerDisplay();
}

const productCards = document.querySelectorAll('.product-card');
productCards.forEach(card => {
    card.addEventListener('click', () => {
        if (card.disabled) return;
        productCards.forEach(item => item.classList.remove('active'));
        card.classList.add('active');
    });
});

const clock = new THREE.Clock();
function animate() {
    requestAnimationFrame(animate);
    const delta = clock.getDelta();
    interaction.update(delta);
    updateWaxCracks(crackSystem, delta);
    controls.update();
    renderer.render(scene, camera);
}
animate();

const resizeObserver = new ResizeObserver(() => {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
});
resizeObserver.observe(container);