import * as THREE from 'three';

// Two-bone inverse kinematics (closed form: the law of cosines, a pole picks which way the middle
// joint points). For arms and legs this beats three.js's iterative CCDIKSolver, which bends limbs in
// odd places. Works on any Object3D chain: upper -> lower -> end (end is a child of lower, e.g. the
// paw bone, or an empty marking the foot).
const _A = new THREE.Vector3(), _B = new THREE.Vector3(), _C = new THREE.Vector3();
const _T = new THREE.Vector3(), _dir = new THREE.Vector3(), _pole = new THREE.Vector3();
const _Bt = new THREE.Vector3(), _Ct = new THREE.Vector3(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3();
const _q = new THREE.Quaternion(), _wq = new THREE.Quaternion(), _pq = new THREE.Quaternion();

// rotate `bone` about its own origin so that the world point `from` (on its chain) swings to `to`
function aim(bone, from, to) {
  bone.getWorldPosition(_A);
  _v1.subVectors(from, _A).normalize();
  _v2.subVectors(to, _A).normalize();
  if (_v1.lengthSq() < 1e-10 || _v2.lengthSq() < 1e-10) return;
  _q.setFromUnitVectors(_v1, _v2);
  bone.getWorldQuaternion(_wq);
  bone.parent.getWorldQuaternion(_pq);
  bone.quaternion.copy(_pq.invert().multiply(_q.multiply(_wq)));
  bone.updateWorldMatrix(false, true);
}

/**
 * Bend upper/lower so `end` reaches `target` (world), the middle joint pointing toward `pole` (world).
 * Out-of-reach targets are reached for as far as the limb goes.
 */
export function solveTwoBone(upper, lower, end, target, pole) {
  upper.updateWorldMatrix(true, true);
  upper.getWorldPosition(_A);
  lower.getWorldPosition(_B);
  end.getWorldPosition(_C);
  const la = _A.distanceTo(_B), lb = _B.distanceTo(_C);
  _T.copy(target);
  _dir.subVectors(_T, _A);
  const d = THREE.MathUtils.clamp(_dir.length(), Math.abs(la - lb) + 1e-4, (la + lb) * 0.999);
  _dir.normalize();
  const cosA = THREE.MathUtils.clamp((la * la + d * d - lb * lb) / (2 * la * d), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  _pole.subVectors(pole, _A);
  _pole.addScaledVector(_dir, -_pole.dot(_dir));
  if (_pole.lengthSq() < 1e-8) _pole.set(0, 0, 1).addScaledVector(_dir, -_dir.z);
  _pole.normalize();
  _Bt.copy(_A).addScaledVector(_dir, la * cosA).addScaledVector(_pole, la * sinA);
  _Ct.copy(_A).addScaledVector(_dir, d);
  aim(upper, _B, _Bt);
  lower.getWorldPosition(_B);
  end.getWorldPosition(_C);
  aim(lower, _C, _Ct);
}
