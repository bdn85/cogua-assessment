/** The three recipes from the brief, verbatim. */
export const RECIPES = [
  {
    id: "chili",
    text: "GRANDMA'S CHILI. 2 lbs ground beef, 1 onion diced, 1 (15 oz) can kidney beans drained, 1 tbsp chili powder (2 if you like it hot), 1 can crushed tomatoes, salt to taste. Simmer 1 hr. Serves 6-8.",
  },
  {
    id: "pancakes",
    text: "Pancakes: 200g flour, 2 eggs, 300 ml milk, 1 tbsp sugar, 1 tsp baking powder (NOT soda), pinch of salt. Makes about 12 pancakes.",
  },
  {
    id: "pasta",
    text: "lemon garlic pasta!! you'll need about half a box of spaghetti (8oz), 3 cloves garlic or 1 1/2 tsp jarred, 1/4 cup olive oil, zest of 1 lemon plus the juice, parmesan?? lots. the original had heavy cream but i cut it.",
  },
] as const;

export type RecipeId = (typeof RECIPES)[number]["id"];
