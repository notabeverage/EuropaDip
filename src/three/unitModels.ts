import * as THREE from 'three';
import type { UnitType } from '../shared/types.ts';

/**
 * Builds a composite 4–5 part procedural 3D model for each Diplomacy unit type,
 * grounded at local y = 0 so placing it on a sphere centroid with +Y aligned to the surface normal
 * keeps every unit seated flush on its spherical province.
 */
export function createUnitModelGroup(
  type: UnitType,
  powerColorHex: string,
  powerCode: string
): THREE.Group {
  const group = new THREE.Group();

  const hullMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(powerColorHex),
    roughness: 0.35,
    metalness: 0.65,
  });

  const trimMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#0F172A'),
    roughness: 0.72,
    metalness: 0.25,
  });

  const accentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#E2E8F0'),
    emissive: new THREE.Color(powerColorHex),
    emissiveIntensity: 0.35,
    roughness: 0.2,
    metalness: 0.85,
  });

  if (type === 'army') {
    // 5-part Armored Ice-Crawler / Walker
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.032, 0.13), trimMat);
    base.position.set(0, 0.016, 0);

    const leftTread = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.038, 0.14), trimMat);
    leftTread.position.set(-0.055, 0.019, 0);

    const rightTread = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.038, 0.14), trimMat);
    rightTread.position.set(0.055, 0.019, 0);

    const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.048, 0.045, 6), hullMat);
    turret.position.set(0, 0.052, -0.01);

    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.01, 0.085, 8), accentMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.058, 0.052);

    group.add(base, leftTread, rightTread, turret, barrel);
  } else if (type === 'cruiser') {
    // 5-part Surface Hydrofoil Cruiser
    const keel = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.024, 0.16), hullMat);
    keel.position.set(0, 0.012, 0);

    const prow = new THREE.Mesh(new THREE.ConeGeometry(0.032, 0.065, 4), hullMat);
    prow.rotation.x = Math.PI / 2;
    prow.rotation.y = Math.PI / 4;
    prow.position.set(0, 0.016, 0.105);

    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.038, 0.055), trimMat);
    bridge.position.set(0, 0.04, -0.015);

    const radar = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.032, 6), accentMat);
    radar.position.set(0, 0.072, -0.018);

    const wings = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.008, 0.035), accentMat);
    wings.position.set(0, 0.016, -0.025);

    group.add(keel, prow, bridge, radar, wings);
  } else {
    // 5-part Abyssal Submarine
    const hull = new THREE.Mesh(new THREE.CapsuleGeometry(0.026, 0.105, 6, 12), hullMat);
    hull.rotation.x = Math.PI / 2;
    hull.position.set(0, 0.028, 0);

    const sail = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.036, 0.042), trimMat);
    sail.position.set(0, 0.06, 0.01);

    const periscope = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.024, 6), accentMat);
    periscope.position.set(0, 0.086, 0.018);

    const divePlanes = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.007, 0.024), trimMat);
    divePlanes.position.set(0, 0.028, 0.025);

    const propRing = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.005, 6, 12), accentMat);
    propRing.position.set(0, 0.028, -0.075);

    group.add(hull, sail, periscope, divePlanes, propRing);
  }

  // Crisp enlarged tactical insignia sprite anchored above the unit so top-down views never clip
  const badge = createUnitCallsignSprite(powerCode, type, powerColorHex);
  badge.name = 'unit-badge';
  badge.position.set(0, 0.145, 0);
  group.add(badge);

  return group;
}

function createUnitCallsignSprite(
  powerCode: string,
  unitType: UnitType,
  colorHex: string
): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 280;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = 'rgba(4, 7, 12, 0.94)';
  ctx.strokeStyle = colorHex;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.roundRect(6, 6, 268, 84, 12);
  ctx.fill();
  ctx.stroke();

  const unitLetter = unitType === 'army' ? 'A' : unitType === 'cruiser' ? 'C' : 'S';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 42px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${powerCode}·${unitLetter}`, 140, 50);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({
    map: texture,
    // Opaque pass, like the unit meshes, so translucent shells in front of the tag blend over it.
    transparent: false,
    alphaTest: 0.5,
    depthTest: true,
    depthWrite: true,
  });
  const sprite = new THREE.Sprite(mat);
  // Anchor at bottom-center so camera-facing tilt stays cleanly above the unit mesh
  sprite.center.set(0.5, 0.0);
  sprite.scale.set(0.35, 0.12, 1);
  return sprite;
}
