import mongoose from 'mongoose';
import { withTransaction } from './helper/transaction';
import Team from './model/team';
import { User } from './model/user';

(async () => {
  await mongoose.connect('mongodb://mongo:27017/fabulove?replicaSet=rs0&directConnection=false');
  console.log('connected');

  const probeId = new mongoose.Types.ObjectId();
  const team = new Team({ _id: probeId, name: 'ROLLBACK_PROBE', creatorId: probeId, members: [] });

  let caught = null;
  try {
    await withTransaction(async (session) => {
      await team.save({ session });
      console.log('team saved inside txn');
      throw new Error('SIMULATED_FAILURE_AFTER_TEAM_SAVE');
    });
  } catch (e) {
    caught = e.message;
  }

  console.log('caught error:', caught);

  const found = await Team.findById(probeId);
  console.log('team after rollback (should be null):', found);

  await mongoose.disconnect();
  process.exit(found ? 1 : 0);
})();
