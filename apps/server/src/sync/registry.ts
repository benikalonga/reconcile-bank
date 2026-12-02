import { reconCommands } from '../domain/recon';
import type { CommandRegistry } from './engine';

export const registry: CommandRegistry = {
  ...reconCommands,
};
