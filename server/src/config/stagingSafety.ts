export const stagingExternalIntegrationsDisabled =
  process.env.NODE_ENV === "staging" &&
  process.env.STAGING_DISABLE_EXTERNAL_INTEGRATIONS === "true";

export const assertExternalIntegrationsEnabled = (service: string): void => {
  if (stagingExternalIntegrationsDisabled) {
    throw new Error(`${service} is disabled in staging.`);
  }
};
