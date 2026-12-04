export interface DashMessage {
  id: string;
  t: string;
  role: 'user' | 'bot';
  speaker: string;
  text: string;
  groupId?: number;
}
