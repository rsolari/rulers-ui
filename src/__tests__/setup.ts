import '@testing-library/jest-dom/vitest';
import { vi } from 'vitest';

// Next.js enforces this import boundary at build time; Vitest executes server modules directly.
vi.mock('server-only', () => ({}));
