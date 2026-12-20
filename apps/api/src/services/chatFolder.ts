/** Where a person's own attachments and the files Tavo makes for them are stored, and nowhere else is read for them. */
export const chatFolder = (companyId: string, userId: string) => `${companyId}/ai-chat/${userId}/`;
