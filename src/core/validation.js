/**
 * Validadores de argumentos para el límite IPC.
 *
 * Cada validador es una función (value, path) => valorNormalizado que lanza
 * VRaptorError(E_INVALID_ARG) si el valor no cumple. Se componen para describir
 * el esquema exacto que acepta cada canal; cualquier propiedad no declarada se rechaza.
 */
import { ErrorCode, VRaptorError } from './errors.js';

function fail(path, reason) {
  throw new VRaptorError(ErrorCode.INVALID_ARG, { detail: `${path || 'argumento'}: ${reason}` });
}

/** Acepta solo `undefined` o `null` (canales sin argumentos). */
export function none() {
  return (value, path = '') => {
    if (value !== undefined && value !== null) fail(path, 'no se esperaban argumentos');
    return undefined;
  };
}

export function string({ minLength = 0, maxLength = 256, pattern } = {}) {
  return (value, path = '') => {
    if (typeof value !== 'string') fail(path, 'se esperaba texto');
    if (value.length < minLength) fail(path, `longitud mínima ${minLength}`);
    if (value.length > maxLength) fail(path, `longitud máxima ${maxLength}`);
    if (value.includes('\0')) fail(path, 'contiene caracteres no permitidos');
    if (pattern && !pattern.test(value)) fail(path, 'formato no válido');
    return value;
  };
}

export function integer({ min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  return (value, path = '') => {
    if (!Number.isSafeInteger(value)) fail(path, 'se esperaba un número entero');
    if (value < min || value > max) fail(path, `debe estar entre ${min} y ${max}`);
    return value;
  };
}

/** Número finito (admite decimales). */
export function number({ min = -Number.MAX_VALUE, max = Number.MAX_VALUE } = {}) {
  return (value, path = '') => {
    if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'se esperaba un número');
    if (value < min || value > max) fail(path, `debe estar entre ${min} y ${max}`);
    return value;
  };
}

/** Acepta null además de lo que acepte el validador. */
export function nullable(validator) {
  return (value, path) => (value === null ? null : validator(value, path));
}

export function boolean() {
  return (value, path = '') => {
    if (typeof value !== 'boolean') fail(path, 'se esperaba verdadero/falso');
    return value;
  };
}

export function oneOf(allowed) {
  const set = new Set(allowed);
  return (value, path = '') => {
    if (!set.has(value)) fail(path, `valor no permitido (opciones: ${[...set].join(', ')})`);
    return value;
  };
}

/** Arreglo de elementos validados, con cantidad acotada y sin duplicados. */
export function arrayOf(validator, { minLength = 0, maxLength = 100 } = {}) {
  return (value, path = '') => {
    if (!Array.isArray(value)) fail(path, 'se esperaba una lista');
    if (value.length < minLength) fail(path, `al menos ${minLength} elemento(s)`);
    if (value.length > maxLength) fail(path, `como máximo ${maxLength} elementos`);
    const out = value.map((v, i) => validator(v, `${path}[${i}]`));
    if (new Set(out).size !== out.length) fail(path, 'elementos repetidos');
    return out;
  };
}

/** Marca una propiedad como opcional dentro de object(). */
export function optional(validator) {
  const wrapped = (value, path) => (value === undefined ? undefined : validator(value, path));
  wrapped.optional = true;
  return wrapped;
}

/**
 * Objeto plano con propiedades exactas. Rechaza propiedades desconocidas,
 * prototipos distintos de Object y claves heredadas.
 */
export function object(shape) {
  const keys = Object.keys(shape);
  return (value, path = '') => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(path, 'se esperaba un objeto');
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) fail(path, 'se esperaba un objeto plano');
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(shape, key)) fail(path ? `${path}.${key}` : key, 'propiedad no permitida');
    }
    const out = {};
    for (const key of keys) {
      const childPath = path ? `${path}.${key}` : key;
      const raw = Object.hasOwn(value, key) ? value[key] : undefined;
      if (raw === undefined && !shape[key].optional) fail(childPath, 'es obligatorio');
      const normalized = shape[key](raw, childPath);
      if (normalized !== undefined) out[key] = normalized;
    }
    return out;
  };
}
