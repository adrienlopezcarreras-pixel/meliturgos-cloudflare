export function validCompanionAppName(name) {
  return typeof name === "string" && name.length <= 200 &&
    name.trim().length > 0 && !/[\p{Cc}\p{Cf}]/u.test(name);
}
