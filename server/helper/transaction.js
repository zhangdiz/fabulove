import mongoose from 'mongoose';

/**
 * 在 MongoDB 事务中执行一段业务逻辑。
 * 回调 work(session) 内的所有写入必须显式带上 { session }，否则不在事务里。
 * 抛错则整个事务自动 abort，所有写入瞬间消失。
 * withTransaction 自带瞬时错误（TransientTransactionError / UnknownTransactionCommitResult）重试。
 */
export async function withTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    session.endSession();
  }
}

export default withTransaction;
