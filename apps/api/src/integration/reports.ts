import { INTEGRATION_REPORT_ACCESS, reportsService } from '../services/reports.service.js';

export const getIntegrationVelocity = (teamId: string) =>
  reportsService.getVelocityData(teamId, INTEGRATION_REPORT_ACCESS);

export const getIntegrationSprintHistory = (teamId: string) =>
  reportsService.getSprintHistory(teamId, INTEGRATION_REPORT_ACCESS);

export const getIntegrationMetrics = (teamId: string) =>
  reportsService.getTeamMetrics(teamId, INTEGRATION_REPORT_ACCESS);

export const getIntegrationInsights = (teamId: string) =>
  reportsService.getInsights(teamId, INTEGRATION_REPORT_ACCESS);
