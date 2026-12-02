// Device driver registry: type -> { Driver, ui() }.
import { ZenggeBar } from './zengge/driver.js';

export const drivers = {
  'zengge-bar': { Driver: ZenggeBar, ui: () => import('../ui/ledbar.js') },
};
