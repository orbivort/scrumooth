import { describe, expect, it, vi } from 'vitest';

import {
  getIntegrationInsights,
  getIntegrationMetrics,
  getIntegrationSprintHistory,
  getIntegrationVelocity,
} from '../../../integration/reports.js';
import { reportsService } from '../../../services/reports.service.js';

describe('integration reports access', () => {
  it('delegates all report reads with the integration access policy', async () => {
    const velocity = vi
      .spyOn(reportsService, 'getVelocityData')
      .mockResolvedValue({ sprints: [] } as never);
    const history = vi.spyOn(reportsService, 'getSprintHistory').mockResolvedValue([] as never);
    const metrics = vi.spyOn(reportsService, 'getTeamMetrics').mockResolvedValue({} as never);
    const insights = vi.spyOn(reportsService, 'getInsights').mockResolvedValue({} as never);

    await expect(getIntegrationVelocity('team-1')).resolves.toEqual({ sprints: [] });
    await expect(getIntegrationSprintHistory('team-1')).resolves.toEqual([]);
    await expect(getIntegrationMetrics('team-1')).resolves.toEqual({});
    await expect(getIntegrationInsights('team-1')).resolves.toEqual({});

    for (const spy of [velocity, history, metrics, insights]) {
      expect(spy).toHaveBeenCalledWith('team-1', expect.anything());
    }
  });
});
