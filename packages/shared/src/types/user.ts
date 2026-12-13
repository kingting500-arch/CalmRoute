export interface User {
  id: string;
  openId: string;
  unionId?: string;
  nickname: string;
  avatarUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface LoginRequest {
  code: string;
}

export interface LoginResponse {
  token: string;
  user: Pick<User, 'id' | 'nickname' | 'avatarUrl'>;
}
