// Test helper: pretends Personafy's capture files do not exist.
// Nothing in the Personafy folder is moved, renamed or changed.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    if (/Persona(%20| )Phi\/src\/media\//.test(specifier)) {
      throw Object.assign(Error("Cannot find module '" + specifier + "'"), { code: 'ERR_MODULE_NOT_FOUND' });
    }
    return next(specifier, context);
  },
});
