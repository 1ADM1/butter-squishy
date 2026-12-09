
import * as THREE from 'three';

import {
    deformButter,
    releaseButter,
    resetButter,
    updateButter
} from './butter.js';

import {
    deformWax,
    resetWax
} from './waxSystem.js';

import {
    triggerWaxCrack,
    clearWaxCracks
} from './waxCrack.js';

import { createSquishySound } from './sound.js';

export function setupInteraction(
    renderer,
    camera,
    controls,
    model,
    wax,
    crackSystem
) {
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();

    const canvas = renderer.domElement;

    const pressPoint = new THREE.Vector3();
    const pressNormal = new THREE.Vector3(0, 0, 1);

    const dragPlane = new THREE.Plane();
    const dragPointWorld = new THREE.Vector3();
    const cameraDirection = new THREE.Vector3();
    const tempLocal = new THREE.Vector3();

    // 射线代理直接使用当前几何。
    // 黏土改变形状后，下一次按压仍然可以打到变形后的表面。
    const proxy = new THREE.Mesh(
        model.geometry,
        new THREE.MeshBasicMaterial({
            side: THREE.DoubleSide
        })
    );

    proxy.visible = false;
    model.butter.add(proxy);

    let pressing = false;
    let activePointerId = null;
    let currentMode = 'slow';

    const sound = createSquishySound();

    const modes = {
        fast: {
            recovery: 7,
            depth: 0.24,
            pressSpeed: 12
        },

        slow: {
            recovery: 3,
            depth: 0.95,
            pressSpeed: 3
        },

        // 黏土模式：更深的塑形、更宽的挤压范围。
        soft: {
            recovery: 0,
            depth: 0.85,
            pressSpeed: 3.5
        }
    };

    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';

    function setPointer(event) {
        const rect = canvas.getBoundingClientRect();

        pointer.x =
            ((event.clientX - rect.left) / rect.width) * 2 - 1;

        pointer.y =
            -((event.clientY - rect.top) / rect.height) * 2 + 1;
    }

    function castFromEvent(event) {
        setPointer(event);

        raycaster.setFromCamera(pointer, camera);

        proxy.updateWorldMatrix(true, false);

        return raycaster.intersectObject(proxy, false)[0] || null;
    }

    function setPressPoint(hit) {
        pressPoint.copy(hit.point);

        model.butter.worldToLocal(pressPoint);

        pressNormal.copy(hit.face.normal).normalize();

        camera.getWorldDirection(cameraDirection).normalize();

        dragPlane.setFromNormalAndCoplanarPoint(
            cameraDirection,
            hit.point
        );
    }

    function updateDragPoint(event) {
        const hit = castFromEvent(event);

        if (hit) {
            setPressPoint(hit);
            return true;
        }

        // 指针离开表面时，沿拖拽平面继续移动。
        if (!raycaster.ray.intersectPlane(
            dragPlane,
            dragPointWorld
        )) {
            return false;
        }

        tempLocal.copy(dragPointWorld);

        model.butter.worldToLocal(tempLocal);

        tempLocal.x = THREE.MathUtils.clamp(
            tempLocal.x,
            -0.95,
            0.95
        );

        tempLocal.y = THREE.MathUtils.clamp(
            tempLocal.y,
            -0.80,
            0.80
        );

        tempLocal.z = THREE.MathUtils.clamp(
            tempLocal.z,
            -0.80,
            0.80
        );

        pressPoint.copy(tempLocal);

        return true;
    }

    function setHint(message) {
        const hint = document.getElementById('scene-hint');

        if (hint) {
            hint.textContent = message;
        }
    }

    function resetAll() {
        pressing = false;
        activePointerId = null;

        controls.enabled = true;

        canvas.style.cursor = 'grab';

        sound.stopSqueeze();

        clearWaxCracks(crackSystem);

        resetButter(model);

        resetWax(wax);

        deformWax(wax);

        model.pressAmount = 0;

        setHint('按住并拖动黄油，可以挤压和刮裂脆皮');
    }

    canvas.addEventListener('pointerdown', event => {
        if (pressing) return;

        const hit = castFromEvent(event);

        if (!hit) return;

        if (event.shiftKey) {
            resetAll();
            return;
        }

        event.preventDefault();

        pressing = true;
        activePointerId = event.pointerId;

        setPressPoint(hit);

        sound.unlock();
        sound.startSqueeze();

        controls.enabled = false;

        canvas.style.cursor = 'grabbing';

        try {
            canvas.setPointerCapture(event.pointerId);
        } catch (_) {}

        if (currentMode === 'soft') {
            setHint('黏土正在被挤压塑形：松手后会保留形状');
        } else {
            setHint('正在拖动挤压：移动指针可以刮裂不同位置');
        }
    });

    canvas.addEventListener('pointermove', event => {
        if (!pressing || event.pointerId !== activePointerId) {
            return;
        }

        event.preventDefault();

        updateDragPoint(event);
    });

    function release(event) {
        if (!pressing) return;

        if (
            event &&
            activePointerId !== null &&
            event.pointerId !== activePointerId
        ) {
            return;
        }

        pressing = false;

        sound.stopSqueeze();
        sound.playRelease(currentMode === 'slow');

        const pointerId = activePointerId;

        activePointerId = null;

        controls.enabled = true;
        canvas.style.cursor = 'grab';

        releaseButter(model);

        if (
            pointerId !== null &&
            canvas.hasPointerCapture(pointerId)
        ) {
            try {
                canvas.releasePointerCapture(pointerId);
            } catch (_) {}
        }

        if (currentMode === 'soft') {
            setHint('黏土已经定型，可以继续揉捏改变形状');
        } else {
            setHint('黄油正在恢复...');
        }
    }

    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('lostpointercapture', release);

    function setMode(mode) {
        if (!modes[mode]) return;

        currentMode = mode;
        model.currentMode = mode;

        if (mode === 'soft') {
            setHint('黏土模式：按压、拖动，形状会持续改变');
        } else if (mode === 'fast') {
            setHint('快回弹模式');
        } else {
            setHint('慢回弹模式');
        }
    }

    function update(delta) {
        const dt = THREE.MathUtils.clamp(delta || 0, 0, 0.05);

        const config = modes[currentMode];

        const target = pressing ? 1 : 0;

        const speed = pressing
            ? config.pressSpeed
            : config.recovery;

        if (currentMode !== 'soft') {
            model.pressAmount +=
                (target - model.pressAmount) *
                (1 - Math.exp(-speed * dt));

            model.pressAmount = THREE.MathUtils.clamp(
                model.pressAmount,
                0,
                1
            );
        } else {
            // 黏土模式的按压强度不参与回弹。
            model.pressAmount = pressing ? 1 : 0;
        }

        updateButter(model, dt, currentMode);

        if (pressing) {
            deformButter(
                model,
                pressPoint,
                pressNormal,
                model.pressAmount,
                config.depth,
                dt
            );

            sound.updateSqueeze(model.pressAmount);

            // 蜡皮裂纹仍然沿用原来的系统。
            const deep = THREE.MathUtils.clamp(
                (config.depth - 0.3) / 0.65,
                0,
                1
            );

            const crackDt =
                dt * (1 + 1.5 * deep * model.pressAmount);

            const before =
                crackSystem?.flyingShards?.length || 0;

            triggerWaxCrack(
                crackSystem,
                pressPoint,
                pressNormal,
                crackDt
            );

            const after =
                crackSystem?.flyingShards?.length || 0;

            if (after > before) {
                sound.playCrack(after - before);
            }
        }

        // 蜡皮根据内芯当前形状更新位置。
        deformWax(wax);

        if (
            !pressing &&
            currentMode !== 'soft' &&
            model.pressAmount <= 0.001 &&
            model.elasticDents.length === 0
        ) {
            model.pressAmount = 0;

            setHint('按住并拖动黄油，可以挤压和刮裂脆皮');
        }
    }

    return {
        update,
        setMode,
        reset: resetAll,
        setSoundEnabled: sound.setEnabled
    };
}
