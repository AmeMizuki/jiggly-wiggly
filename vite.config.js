// base './' 讓 dist 可放在任何子路徑；@jsquash 用 import.meta.url 找 wasm，不能被預先打包
export default { base: './', optimizeDeps: { exclude: ['@jsquash/webp'] } };
