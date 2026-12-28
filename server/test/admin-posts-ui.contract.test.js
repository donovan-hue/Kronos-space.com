const test = require("node:test");
const assert = require("node:assert/strict");
const adminRouter = require("../src/modules/admin/admin.routes");
const Post = require("../src/modules/posts/Post");
const normalizePost = require("../src/modules/posts/normalizePost");

const sourcePost = { _id: "64b000000000000000000001", content: "Hola", author: { username: "ana" }, moderation: { hidden: true, reason: "regla", hiddenBy: "privado" } };

test("O-01/O-02: solo listado administrativo añade estado mínimo de moderación", async () => {
  assert.equal(normalizePost(sourcePost, "user").moderation, undefined);
  const originalFind = Post.find;
  const originalCount = Post.countDocuments;
  Post.find = () => ({ populate() { return this; }, sort() { return this; }, skip() { return this; }, limit() { return this; }, async lean() { return [sourcePost]; } });
  Post.countDocuments = async () => 1;
  try {
    const handler = adminRouter.stack.find((layer) => layer.route?.path === "/posts").route.stack.at(-1).handle;
    const res = { status(c) { this.code = c; return this; }, json(body) { this.body = body; return this; } };
    await handler({ user: { id: "admin" }, query: {} }, res);
    assert.deepEqual(res.body.posts[0].moderation, { hidden: true, reason: "regla" });
    assert.equal(res.body.posts[0].moderation.hiddenBy, undefined);
    assert.ok(adminRouter.stack.some((layer) => !layer.route && layer.handle.name === "requireAdmin"), "el router exige admin");
  } finally { Post.find = originalFind; Post.countDocuments = originalCount; }
});
