// Place this module beside assets/. Use the same Three.js version as the renderer.
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import Boxing from './assets/animators/BoxingCounterStrikerHybridAnimator.js';
import MuayThai from './assets/animators/MuayThaiKickboxingAnimator.js';
import Grappling from './assets/animators/JiuJitsuSamboGrapplingAnimator.js';

// To swap pedigrees, change these three values or pass a pedigrees override.
export const PEDIGREES = Object.freeze({ A: 'boxing', B: 'muayThai', C: 'grappling' });
export const DEFAULT_IDLES = Object.freeze({
  boxing: 'HybridMMAIdle', muayThai: 'StanceIdle', grappling: 'Standing'
});
const CLASSES = { boxing: Boxing, muayThai: MuayThai, grappling: Grappling };
const STYLES = Object.keys(CLASSES);
const MODEL_URL = new URL('./assets/UVC_BaseFighter.glb', import.meta.url).href;
const MOVES = new Map(STYLES.map(style => [style, new Set(CLASSES[style].moves)]));
// The BJJ module registers Standing internally but omits it from its menu.
MOVES.get('grappling').add('Standing');

function validID(id) {
  return (typeof id === 'string' && id.trim().length > 0) || Number.isFinite(id);
}

// Each module immediately poses its model in the constructor. Restore the
// unposed clone after each construction, before the next bind capture.
function attach(model, options) {
  const rest = [];
  model.traverse(b => {
    if (b.isBone) rest.push([b,b.position.clone(),b.quaternion.clone(),b.scale.clone()]);
  });
  const animators = {};
  for (const style of STYLES) {
    try {
      animators[style] = new CLASSES[style](model, options);
    } finally {
      for (const [bone,p,q,s] of rest) {
        bone.position.copy(p);
        bone.quaternion.copy(q);
        bone.scale.copy(s);
      }
      model.updateMatrixWorld(true);
    }
  }
  return animators;
}

// The supplied modules cache handedness separately from their stance string.
// Update both after Boxing's StanceSwitchStep, including the grappling side.
function syncStance(f, stance) {
  f.stance = stance;
  const sign = stance === 'orthodox' ? 1 : -1;
  for (const key of STYLES) {
    const a = f.animators[key];
    a.stance = stance;
    a._mirror = sign;
    if (key === 'grappling') a.side = sign === 1 ? 'right' : 'left';
  }
}

function release(model) {
  model.removeFromParent();
  const skeletons = new Set();
  model.traverse(o => { if (o.isSkinnedMesh) skeletons.add(o.skeleton); });
  for (const s of skeletons) s.dispose();
  // Geometry, textures and materials are shared with the template.
}

export class UVCFighterRigController {
  constructor(options = {}) {
    // Accept either new Controller(scene) or new Controller({ scene, ... }).
    if (options.isObject3D) options = { scene: options };
    const { scene = null, loader = new GLTFLoader(), modelURL = MODEL_URL,
      pedigrees = {}, idles = {}, rootMotion = true } = options;
    if (scene && !scene.isObject3D) throw TypeError('Expected a Three.js scene or group');
    this.scene = scene;
    this.loader = loader;
    this.modelURL = modelURL;
    this.rootMotion = rootMotion;
    this.pedigrees = Object.freeze(Object.assign({}, PEDIGREES, pedigrees));
    this.idles = Object.freeze(Object.assign({}, DEFAULT_IDLES, idles));
    for (const key of Object.keys(PEDIGREES)) {
      if (!MOVES.has(this.pedigrees[key])) throw RangeError('Unknown style for pedigree ' + key);
    }
    for (const style of STYLES) {
      if (!MOVES.get(style).has(this.idles[style])) throw RangeError('Invalid idle for ' + style);
    }
    this.fighters = new Map();
    this._loading = null;
    this._template = null;
  }

  // Concurrent preload calls share one request. Failed loads can be retried.
  preload() {
    if (!this._loading) {
      this._loading = Promise.resolve().then(() => this.loader.loadAsync(this.modelURL))
        .then(gltf => {
          if (!gltf.scene || !gltf.scene.isObject3D) throw Error('Missing GLB scene');
          let meshes = 0;
          const nodes = new Set();
          gltf.scene.traverse(n => nodes.add(n));
          for (const node of nodes) {
            if (!node.isSkinnedMesh) continue;
            meshes++;
            if (!node.skeleton || !node.skeleton.bones.length ||
                node.skeleton.bones.some(b => !nodes.has(b))) {
              throw Error('All skin bones must be inside the cloned GLB scene');
            }
          }
          if (!meshes) throw Error('UVC_BaseFighter.glb has no skinned mesh');
          this._template = gltf.scene;
          return this;
        }).catch(error => {
          this._loading = null;
          throw error;
        });
    }
    return this._loading;
  }

  spawnFighter({ id, pedigree, stance = 'orthodox', position = {},
    rotationY = 0, rootMotion = this.rootMotion, floorY } = {}) {
    if (!this._template) throw Error('Await rigController.preload() before spawning');
    if (!validID(id)) throw TypeError('Use a nonempty string or finite numeric fighter ID');
    if (this.fighters.has(id)) throw Error('Duplicate fighter ID ' + id);
    if (!Object.prototype.hasOwnProperty.call(PEDIGREES,pedigree)) {
      throw RangeError('Pedigree must be A, B or C');
    }
    if (!['orthodox','southpaw'].includes(stance)) throw RangeError('Invalid stance');
    const {x=0,y=0,z=0} = position;
    if (![x,y,z,rotationY].every(Number.isFinite)) throw TypeError('Invalid spawn transform');
    const model = SkeletonUtils.clone(this._template);
    model.name = 'UVC-' + id;
    model.position.set(x,y,z);
    model.rotation.y = rotationY;
    if (this.scene) this.scene.add(model);
    try {
      model.updateWorldMatrix(true,true);
      const mat = floorY === undefined ? model.matrixWorld.elements[13] : floorY;
      const animators = attach(model, {stance,rootMotion,floorY:mat});
      const f = {id,pedigree,stance,model,animators,primary:this.pedigrees[pedigree],
        activeStyle:null,activeAnimator:null,revision:0};
      this._idle(f,0);
      f.activeAnimator.update(0);
      this.fighters.set(id,f);
      return f;
    } catch (error) {
      release(model);
      throw error;
    }
  }

  getFighter(id) {
    const f = this.fighters.get(id);
    if (!f) throw RangeError('Unknown fighter ' + id);
    return f;
  }

  _activate(f,style) {
    const previous = f.activeAnimator;
    const next = f.animators[style];
    // Cancel an in-flight update on a cross-style callback. play captures
    // the current pose without writing it. The old animator's state token
    // changes, so its update cannot continue writing after the callback.
    if (previous && previous !== next) previous.play(this.idles[f.activeStyle]);
    f.activeStyle = style;
    f.activeAnimator = next;
    f.revision++;
  }

  _idle(f,blend) {
    const a = f.animators[f.primary];
    a.play(this.idles[f.primary], {loop:true,blend});
    this._activate(f,f.primary);
  }

  returnToIdle(id,{blend=.16}={}) {
    this._idle(this.getFighter(id),blend);
  }

  // Native callback signatures are preserved. Impact receives
  // (moveName, animator, eventOrCue), completion receives (moveName, animator).
  // style is optional. Shared names resolve primary first, then remaining animator styles.
  triggerMove(id,moveName,options={}) {
    const f = this.getFighter(id);
    const {style, onImpact, onComplete, returnToIdle=true, idleBlend=.16} = options;
    const owner = style === undefined
      ? [f.primary,...STYLES].find(key => MOVES.get(key).has(moveName)) : style;
    if (!MOVES.has(owner) || !MOVES.get(owner).has(moveName)) {
      throw RangeError('No matching animator for ' + String(moveName));
    }
    for (const fn of [onImpact,onComplete]) {
      if (fn != null && typeof fn !== 'function') throw TypeError('Invalid move callback');
    }
    if (!Number.isFinite(idleBlend) || idleBlend<0) throw RangeError('Invalid idleBlend');
    const animator = f.animators[owner];
    const revision = f.revision+1;
    const current = () => this.fighters.get(id)===f && f.revision===revision;
    const args = Object.assign({},options,{
      onImpact:onImpact ? (...v) => { if (current()) onImpact(...v); } : null,
      onComplete:(name,source) => {
        if (!current()) return;
        if (source.stance !== f.stance) syncStance(f,source.stance);
        // A move queued by the callback takes precedence over auto-idle.
        try {
          if (onComplete) onComplete(name,source);
        } finally {
          if (returnToIdle && current()) this._idle(f,idleBlend);
        }
      }
    });
    // Validate and schedule before canceling the previous action.
    animator.play(moveName,args);
    this._activate(f,owner);
    return animator;
  }

  update(deltaTime) {
    if (!Number.isFinite(deltaTime) || deltaTime<0) throw RangeError('Expected seconds >= 0');
    // A callback can remove, replace or spawn another fighter. Snapshot the
    // scheduled actors so a replacement cannot consume the previous frame.
    const frame = Array.from(this.fighters.values(), f => [f,f.revision]);
    for (const [f,revision] of frame) {
      if (this.fighters.get(f.id)===f && f.revision===revision) {
        f.activeAnimator.update(deltaTime);
      }
    }
  }

  removeFighter(id) {
    const f = this.fighters.get(id);
    if (!f) return false;
    this.fighters.delete(id);
    f.revision++;
    release(f.model);
    return true;
  }

  clear() {
    for (const id of this.fighters.keys()) this.removeFighter(id);
  }
}

export default UVCFighterRigController;

/*
import UVCFighterRigController from './UVCFighterRigController.js';
const rigController = new UVCFighterRigController({scene,rootMotion:false});
await rigController.preload();
const red = rigController.spawnFighter({id:'fighter1',pedigree:'A',
  stance:'orthodox',position:{x:0,y:0,z:-.55},rotationY:0});
const blue = rigController.spawnFighter({id:'fighter2',pedigree:'A',
  stance:'southpaw',position:{x:0,y:0,z:.55},rotationY:Math.PI});

rigController.triggerMove(red.id,'JabLowKickCombo',{
  onImpact(move,animator,event){ console.log(move,event); },
  onComplete(){ rigController.triggerMove(red.id,'PullCounterCross'); }
});
// In your existing requestAnimationFrame loop, before renderer.render:
rigController.update(deltaTime); // seconds, once per frame

// For looping controls use returnToIdle(id) to release them. Use
// {returnToIdle:false} to keep a knockout or a native ground finish.
// Each fighter exposes .model for engine positioning. Do not run extra
// mixers or manually update the three animator instances on those bones.
*/
