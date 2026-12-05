import {ProjectError} from './project-files.mjs';

export const defaultProjectPolicy = Object.freeze({fileReads: true, fileDrafts: true, gitSummary: true, revision: 0});

export function validateProjectPolicy(input) {
  const keys = ['fileReads', 'fileDrafts', 'gitSummary', 'revision'];
  if (!input || Array.isArray(input) || Object.keys(input).length !== keys.length ||
      keys.some(key => !Object.hasOwn(input, key)) ||
      !Number.isSafeInteger(input.revision) || input.revision < 0 ||
      keys.slice(0, -1).some(key => typeof input[key] !== 'boolean')) {
    throw new ProjectError(400, 'Supply the current revision and all three supported project permissions.');
  }
  if (input.fileDrafts && !input.fileReads) {
    throw new ProjectError(400, 'File proposals require project file access.');
  }
  return input;
}
