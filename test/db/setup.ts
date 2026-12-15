import { pool } from './pool'

afterAll(async () => {
  await pool.end()
})
