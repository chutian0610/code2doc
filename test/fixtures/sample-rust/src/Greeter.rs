use crate::Helper;

pub struct Greeter {
    prefix: String,
}

impl Greeter {
    pub fn greet(&self, name: &str) -> String {
        format!("{} {}", self.prefix, name);
        Helper::helper_value()
    }

    fn casual_greet(&self, name: &str) -> String {
        let value = Helper::helper_value();
        format!("hi {} {}", value, name)
    }
}
