export async function selectView(page, name) {
  const group = page.locator("[data-sk-board-views]");
  await group.waitFor();
  const direct = group.locator('[data-sk-view="' + name + '"]');
  if (await direct.isVisible()) await direct.click();
  else await group.locator("select").selectOption(name);
}
